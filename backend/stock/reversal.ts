// --------------------------------------------
// 入库冲红、出库冲红（S3）：反向单据，撤回对库存、设备、合同执行数量的影响
// 冲红 = 货没发出、扫错、录错；客户收到后退回 = 退货（走 RMA）
// --------------------------------------------
import type { Express, Response } from 'express';
import type Database from 'better-sqlite3';
import { validateStockReversal, type StockReversalDevice } from '../../shared/domain/reversal';
import { localDate } from '../../shared/domain/workCalendar';
import { actorId, actorName, scopeCanSee } from '../auth';
import { emitEvent, FlowError, nowIso } from '../flow/common';
import type { Ledger } from '../warehouse/ledger';

type Kind = 'PURCHASE' | 'SALES';

/**
 * S5：经库存账生成的单据按通用冲红（按原单据的变动记录还原设备与数量）。
 * 退货收货（RETURN_IN）：收错时冲红，设备回到收货前、退货单回到待收货；已按检验结果处理的不能冲（设备之后已有单据）。
 */
const GENERIC_REVERSIBLE = ['ISSUE_OUT', 'STOCKTAKE_GAIN', 'STOCKTAKE_LOSS', 'LOCATION_ADJUST', 'BIN_MOVE', 'RETURN_IN'];

export interface StockReversalDeps {
  generateDocNo(prefix: string): string;
  createMovement(
    modelId: number, modelName: string, warehouse: string, typeId: string, typeName: string, qty: number, docNo: string,
    contractId: number | null, contractType: Kind | null, companyId: number | null, companyName: string | null,
    terminalId: number | null, terminalName: string | null
  ): void;
  logOperation(type: Kind, contractId: number, description: string): void;
  recheck(type: Kind, contractId: number): void;
  /** S5 */
  ledger: Ledger;
  /** 通用冲红后的业务回写（领用单状态等），在同一事务内 */
  afterGenericReversal(doc: any, reversed: { serials: string[]; quantities: Array<{ line_id: number; product_id: number; quantity: number }> }): void;
}

interface DocItem {
  item_id: number;
  serial_number: string;
  reversed_at: string | null;
  line_id: number;
  contract_line_id: number | null;
  product_model_id: number;
  product_name: string;
  warehouse: string | null;
}

const DOWNSTREAM_LABEL = { outbound: '销售出库', repair: '维修工单', return: '退货单', loan: '借出单' } as const;

export function registerStockReversalRoutes(app: Express, db: Database.Database, deps: StockReversalDeps) {
  const handle = (res: Response, fn: () => unknown) => {
    try {
      res.json(fn() ?? { success: true });
    } catch (e: any) {
      if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
      console.error('冲红接口异常', e);
      res.status(500).json({ error: '服务异常，请稍后重试' });
    }
  };

  const loadDoc = (id: number) => {
    const doc = db.prepare('SELECT * FROM stock_documents WHERE id = ?').get(id) as any;
    if (!doc || !scopeCanSee('STOCK_DOCUMENT', doc)) throw new FlowError(404, '单据不存在');
    if (doc.business_type !== 'PURCHASE_IN' && doc.business_type !== 'SALES_OUT' && !GENERIC_REVERSIBLE.includes(doc.business_type)) {
      throw new FlowError(400, '只能冲红采购入库、销售出库、领用、盘点调整单、移库单、退货收货单');
    }
    return doc;
  };

  /** 数量物料的入库 / 出库单、S5 单据：走通用冲红 */
  const isGeneric = (doc: any) =>
    GENERIC_REVERSIBLE.includes(doc.business_type) ||
    !(db.prepare('SELECT 1 FROM stock_document_line_items i JOIN stock_document_lines l ON l.id = i.document_line_id WHERE l.document_id = ? LIMIT 1').get(doc.id));

  const genericCheck = (doc: any) => {
    const r = deps.ledger.reversalCheck(doc.id);
    return {
      document: doc,
      direction: doc.direction,
      generic: true,
      items: r.items.map((i) => ({ serial_number: i.serial_number, product_name: i.product_name, reversed_at: i.reversed_at, device_status: i.device_status, downstream: [], eligible: i.eligible, reason: i.reason })),
      quantity_lines: r.qtyLines,
      can_reverse: r.items.some((i) => i.eligible) || r.qtyLines.some((q) => q.remaining > 0),
    };
  };

  const genericReverse = (doc: any, body: any) => {
    const reason = String(body?.reason ?? '').trim();
    const serials = Array.isArray(body?.serial_numbers) ? (body.serial_numbers as unknown[]).map((x) => String(x).trim()).filter(Boolean) : [];
    const quantities: Record<number, number> = {};
    if (body?.quantities && typeof body.quantities === 'object') {
      for (const [k, v] of Object.entries(body.quantities)) if (Number(v) > 0) quantities[Number(k)] = Number(v);
    }
    const before = deps.ledger.reversalCheck(doc.id);
    const type: Kind | null = doc.business_type === 'PURCHASE_IN' ? 'PURCHASE' : doc.business_type === 'SALES_OUT' ? 'SALES' : null;
    let result: { id: number; doc_no: string; count: number } = { id: 0, doc_no: '', count: 0 };
    db.transaction(() => {
      result = deps.ledger.reverseDocument(doc.id, reason, { serial_numbers: serials, quantities });
      const after = deps.ledger.reversalCheck(doc.id);
      const reversedSerials = after.items.filter((i) => i.reversed_at && !before.items.find((b) => b.item_id === i.item_id)?.reversed_at).map((i) => i.serial_number);
      const reversedQty = after.qtyLines
        .map((q) => ({ line_id: q.line_id, product_id: q.product_id, quantity: (before.qtyLines.find((b) => b.line_id === q.line_id)?.remaining ?? 0) - q.remaining }))
        .filter((q) => q.quantity > 0);
      // 采购入库、销售出库：回退合同执行数量；待检记录同步减少
      if (type) {
        const column = type === 'PURCHASE' ? 'delivered_quantity' : 'shipped_quantity';
        const table = type === 'PURCHASE' ? 'purchase_contract_lines' : 'sales_contract_lines';
        for (const q of reversedQty) {
          const line = after.lines.find((l: any) => l.id === q.line_id);
          // 期初导入的已执行数量（opening_*，WP3）是下限：冲红只撤回单据带来的数量
          if (line?.contract_line_id) db.prepare(`UPDATE ${table} SET ${column} = MAX(COALESCE(opening_${column}, 0), COALESCE(${column}, 0) - ?) WHERE id = ?`).run(q.quantity, line.contract_line_id);
          if (type === 'PURCHASE') {
            let left = q.quantity;
            for (const il of db.prepare(`SELECT * FROM inspection_lines WHERE arrival_doc_id = ? AND product_id = ? AND result IS NULL AND serial_number IS NULL ORDER BY id`).all(doc.id, q.product_id) as any[]) {
              if (left <= 0) break;
              const take = Math.min(left, Number(il.quantity));
              if (take >= Number(il.quantity)) db.prepare(`UPDATE inspection_lines SET result = 'REVERSED' WHERE id = ?`).run(il.id);
              else db.prepare('UPDATE inspection_lines SET quantity = quantity - ? WHERE id = ?').run(take, il.id);
              left -= take;
            }
          }
        }
        if (doc.contract_id) deps.logOperation(type, doc.contract_id, `${type === 'PURCHASE' ? '入库' : '出库'}冲红 ${result.doc_no}（原单 ${doc.doc_no}）：${reason}`);
      }
      deps.afterGenericReversal(doc, { serials: reversedSerials, quantities: reversedQty });
    })();
    if (type && doc.contract_id) deps.recheck(type, doc.contract_id);
    return { success: true, reversal_document_id: result.id, reversal_doc_no: result.doc_no, count: result.count };
  };

  const docItems = (docId: number): DocItem[] =>
    db.prepare(`
      SELECT i.id AS item_id, i.serial_number, i.reversed_at, l.id AS line_id, l.contract_line_id, l.product_model_id, l.product_name, l.warehouse
      FROM stock_document_line_items i JOIN stock_document_lines l ON l.id = i.document_line_id
      WHERE l.document_id = ? ORDER BY i.id
    `).all(docId) as DocItem[];

  /** 设备现状与后续单据（入库冲红看全部后续；出库冲红只看出库之后的单据） */
  const deviceStates = (doc: any, sns: string[]): StockReversalDevice[] =>
    sns.map((sn) => {
      const d = db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
      if (!d) return { serial_number: sn, status_id: 'MISSING', status_name: '设备档案不存在' };
      const since = doc.business_type === 'SALES_OUT' ? String(doc.movement_date || '') : '';
      const downstream: string[] = [];
      if (doc.business_type === 'PURCHASE_IN') {
        const out = db.prepare(`
          SELECT 1 FROM stock_document_line_items i JOIN stock_document_lines l ON l.id = i.document_line_id JOIN stock_documents s ON s.id = l.document_id
          WHERE i.serial_number = ? AND s.business_type = 'SALES_OUT' AND i.reversed_at IS NULL LIMIT 1
        `).get(sn);
        if (out) downstream.push(DOWNSTREAM_LABEL.outbound);
      }
      if (db.prepare(`SELECT 1 FROM repair_tickets WHERE device_sn = ? AND COALESCE(created_at, '') >= ? LIMIT 1`).get(sn, since)) downstream.push(DOWNSTREAM_LABEL.repair);
      // S5：预留、让步接收确认中、领用 / 调拨 / 盘点等库存单据
      if (db.prepare(`SELECT 1 FROM stock_reservations WHERE serial_number = ? AND status = 'ACTIVE'`).get(sn)) downstream.push('预留');
      if (doc.business_type === 'PURCHASE_IN' && db.prepare(`SELECT 1 FROM inspection_lines WHERE serial_number = ? AND arrival_doc_id = ? AND disposal = 'CONCESSION' AND result = 'FAIL'`).get(sn, doc.id)) downstream.push('让步接收确认中');
      if (doc.business_type === 'PURCHASE_IN' && d.status_id === 'STOCK' && d.last_doc_no && d.last_doc_no !== doc.doc_no) {
        const later = db.prepare('SELECT business_type FROM stock_documents WHERE doc_no = ?').get(d.last_doc_no) as any;
        if (later && !['INSPECT_PASS', 'INSPECT_FAIL', 'CONCESSION_IN'].includes(later.business_type)) downstream.push(`库存单据 ${d.last_doc_no}`);
      }
      if (db.prepare(`SELECT 1 FROM return_orders WHERE (device_sn = ? OR replacement_sn = ?) AND COALESCE(created_at, '') >= ? LIMIT 1`).get(sn, sn, since)) downstream.push(DOWNSTREAM_LABEL.return);
      // S6：已进入安装验收（验收单、试运行、在用、停用）的设备，须先撤销验收再冲红出库
      if (doc.business_type === 'SALES_OUT') {
        if (d.operation_status && !['PENDING_INSTALL', 'WITHDRAWN'].includes(d.operation_status)) downstream.push('已安装验收 / 试运行');
        else if (db.prepare(`SELECT 1 FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = ? AND a.status NOT IN ('FAILED') LIMIT 1`).get(d.id)) downstream.push('安装验收单');
      }
      if (db.prepare(`SELECT 1 FROM loan_orders WHERE device_sn_list LIKE ? AND COALESCE(start_date, '') >= ? LIMIT 1`).get(`%"${sn}"%`, since)) downstream.push(DOWNSTREAM_LABEL.loan);
      return { serial_number: sn, status_id: d.status_id, status_name: d.status_name, sales_contract_id: d.sales_contract_id ?? null, downstream };
    });

  /** 冲红前检查：每个序列号能否冲红及原因（界面勾选用） */
  app.get('/api/stock-documents/:id/reverse-check', (req, res) => handle(res, () => {
    const doc = loadDoc(Number(req.params.id));
    if (isGeneric(doc)) return genericCheck(doc);
    const direction = doc.business_type === 'PURCHASE_IN' ? 'IN' : 'OUT';
    const items = docItems(doc.id);
    const states = deviceStates(doc, items.map((i) => i.serial_number));
    const rows = items.map((item) => {
      const state = states.find((s) => s.serial_number === item.serial_number)!;
      const v = validateStockReversal(doc, [item], [state], direction, '检查');
      return {
        serial_number: item.serial_number,
        product_name: item.product_name,
        reversed_at: item.reversed_at,
        device_status: state.status_name || state.status_id,
        downstream: state.downstream ?? [],
        eligible: v.length === 0,
        reason: v[0]?.message ?? null,
      };
    });
    return { document: doc, direction, items: rows, can_reverse: rows.some((r) => r.eligible) };
  }));

  /** 冲红：不传序列号即冲整张单（未冲过的部分） */
  app.post('/api/stock-documents/:id/reverse', (req, res) => handle(res, () => {
    const doc = loadDoc(Number(req.params.id));
    if (isGeneric(doc)) return genericReverse(doc, req.body);
    const direction = doc.business_type === 'PURCHASE_IN' ? 'IN' : 'OUT';
    const type: Kind = direction === 'IN' ? 'PURCHASE' : 'SALES';
    const all = docItems(doc.id);
    const requested = Array.isArray(req.body?.serial_numbers) && req.body.serial_numbers.length > 0
      ? (req.body.serial_numbers as unknown[]).map((s) => String(s).trim())
      : all.filter((i) => !i.reversed_at).map((i) => i.serial_number);
    const unknown = requested.filter((sn) => !all.some((i) => i.serial_number === sn));
    if (unknown.length) throw new FlowError(400, `以下序列号不在该单据中：${unknown.join('、')}`);
    const items = all.filter((i) => requested.includes(i.serial_number));
    const reason = String(req.body?.reason ?? '').trim();
    const violations = validateStockReversal(doc, items, deviceStates(doc, items.map((i) => i.serial_number)), direction, reason);
    if (violations.length) {
      const conflict = violations.some((v) => v.field === 'serial_numbers' && !v.message.startsWith('请选择'));
      throw new FlowError(conflict ? 409 : 400, violations[0].message, violations);
    }

    // 按单据行分组
    const groups = new Map<number, DocItem[]>();
    for (const i of items) groups.set(i.line_id, [...(groups.get(i.line_id) ?? []), i]);
    const contract = doc.contract_id
      ? (db.prepare(`SELECT * FROM ${type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(doc.contract_id) as any)
      : null;
    const today = localDate(Date.now());
    let reversalId = 0;
    let reversalNo = '';

    db.transaction(() => {
      reversalNo = deps.generateDocNo(direction === 'IN' ? 'PIR' : 'SOR');
      reversalId = Number(db.prepare(`
        INSERT INTO stock_documents (doc_no, contract_id, contract_type, company_id, company_name, terminal_customer_id, terminal_customer_name,
          direction, business_type, warehouse, movement_date, total_quantity, remarks, created_by_id, operator, operator_id, reversal_of_doc_id, reversal_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reversalNo, doc.contract_id, doc.contract_type, doc.company_id, doc.company_name, doc.terminal_customer_id, doc.terminal_customer_name,
        direction === 'IN' ? 'OUT' : 'IN', direction === 'IN' ? 'PURCHASE_IN_REVERSAL' : 'SALES_OUT_REVERSAL',
        doc.warehouse, today, items.length, `冲红 ${doc.doc_no}：${reason}`, actorId(), actorName(), actorId(), doc.id, reason
      ).lastInsertRowid);

      for (const [, lineItems] of groups) {
        const first = lineItems[0];
        const lineId = Number(db.prepare(`
          INSERT INTO stock_document_lines (document_id, contract_line_id, product_model_id, product_name, warehouse, quantity) VALUES (?, ?, ?, ?, ?, ?)
        `).run(reversalId, first.contract_line_id, first.product_model_id, first.product_name, first.warehouse, lineItems.length).lastInsertRowid);
        const insItem = db.prepare('INSERT INTO stock_document_line_items (document_line_id, serial_number) VALUES (?, ?)');
        lineItems.forEach((i) => insItem.run(lineId, i.serial_number));

        deps.createMovement(
          first.product_model_id, first.product_name, first.warehouse || '未指定',
          direction === 'IN' ? 'PURCHASE_IN_REVERSAL' : 'SALES_OUT_REVERSAL', direction === 'IN' ? '入库冲红' : '出库冲红',
          direction === 'IN' ? -lineItems.length : lineItems.length, reversalNo, doc.contract_id, type,
          doc.company_id ?? null, doc.company_name ?? null, doc.terminal_customer_id ?? null, doc.terminal_customer_name ?? null
        );
        if (first.contract_line_id) {
          const column = direction === 'IN' ? 'delivered_quantity' : 'shipped_quantity';
          const table = direction === 'IN' ? 'purchase_contract_lines' : 'sales_contract_lines';
          db.prepare(`UPDATE ${table} SET ${column} = MAX(COALESCE(opening_${column}, 0), COALESCE(${column}, 0) - ?) WHERE id = ?`).run(lineItems.length, first.contract_line_id);
        }
      }

      const stamp = nowIso();
      for (const i of items) {
        db.prepare('UPDATE stock_document_line_items SET reversed_at = ? WHERE id = ?').run(stamp, i.item_id);
        if (direction === 'IN') {
          db.prepare(`UPDATE devices SET status_id = 'REVERSED', status_name = '已冲红', purchase_contract_id = NULL, last_doc_no = ? WHERE serial_number = ?`).run(reversalNo, i.serial_number);
          db.prepare(`UPDATE inspection_lines SET result = 'REVERSED' WHERE serial_number = ? AND arrival_doc_id = ? AND (result IS NULL OR result = 'FAIL')`).run(i.serial_number, doc.id);
        } else {
          db.prepare(`UPDATE devices SET status_id = 'STOCK', status_name = '在库', sales_contract_id = NULL, current_company_name = NULL, last_doc_no = ? WHERE serial_number = ?`).run(reversalNo, i.serial_number);
        }
      }
      db.prepare('UPDATE stock_documents SET reversed = 1 WHERE id = ?').run(doc.id);
      if (doc.contract_id) {
        deps.logOperation(type, doc.contract_id, `${direction === 'IN' ? '入库' : '出库'}冲红 ${reversalNo}（原单 ${doc.doc_no}，${items.length} 台）：${reason}`);
      }
      emitEvent(db, direction === 'IN' ? 'STOCK_IN_REVERSED' : 'STOCK_OUT_REVERSED', {
        bizType: type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', bizId: doc.contract_id,
        receivers: contract ? [contract.owner_id ?? contract.created_by_id ?? 0] : [],
        payload: { contract_no: contract?.contract_no, doc_no: doc.doc_no, reversal_doc_no: reversalNo, serial_numbers: items.map((i) => i.serial_number), reason },
      });
    })();

    if (doc.contract_id) deps.recheck(type, doc.contract_id);
    return { success: true, reversal_document_id: reversalId, reversal_doc_no: reversalNo, count: items.length };
  }));
}
