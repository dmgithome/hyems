// --------------------------------------------
// 撤销本批导入（WP3）：导入之后没有依赖这批数据的业务时才能撤销，否则 409 列出原因。按“只追加”留痕：
// - 在库设备、数量库存：期初入库单经库存账通用冲红（设备须仍在原处、数量余额够）
// - 医院在用设备：设备没有后续业务时，先冲红期初在用出库单、再冲红期初入库单（设备“已冲红”、不再在用），
//   未完成的巡查计划取消、期初验收单作废、合同已出库减回
// - 未执行完的合同：导入后没有出入库、收付款、人工办理时，期初收付款 / 发票追加冲销记录，合同经流程作废
//   （合同编号加“-撤销批次号”后缀，原编号可以重新导入）
// - 物料、合作伙伴：只删除本批新建且没有被任何数据引用的；本批的更新不还原
// 批次记 undone_at / undone_by / undo_reason / undo_doc_nos。
// --------------------------------------------
import type Database from 'better-sqlite3';
import type { ImportKind, ImportUndoCheck, ImportUndoResult } from '../../shared/domain/openingImport';
import { localDate } from '../../shared/domain/workCalendar';
import { actorId, actorName } from '../auth';
import { FlowError, nowIso } from '../flow/common';
import { TERMINAL_CUSTOMER_REF_LABELS } from '../terminalCustomers';
import type { ImportDeps } from './service';

type ContractKind = 'PURCHASE' | 'SALES';

interface UndoPlan {
  blockers: string[];
  effects: string[];
  notes: string[];
  /** 在撤销事务内执行，返回生成的冲红单据号 */
  apply(reason: string): string[];
  /** 事务提交后执行（合同自动环节重新判断） */
  after?: () => void;
}

/** 引用提示用的表名 */
const TABLE_LABELS: Record<string, string> = {
  ...TERMINAL_CUSTOMER_REF_LABELS,
  purchase_contracts: '采购合同',
  devices: '设备',
  stock_balances: '库存余额',
  stock_document_lines: '库存单据',
  stock_reservations: '库存预留',
  stock_qty_moves: '库存变动',
  stock_serial_moves: '库存变动',
  purchase_contract_lines: '采购合同明细',
  sales_contract_lines: '销售合同明细',
  inspection_lines: '到货验收',
  user_data_scopes: '用户数据范围',
};
const tableLabel = (t: string) => TABLE_LABELS[t] ?? t;

/** 引用合作伙伴（客户、供应商、医院）、物料的列 */
const COMPANY_REF_COLUMN = /(^|_)(customer|company|supplier|borrower)_id$/;
const PRODUCT_REF_COLUMN = /(^|_)(product|product_model|material)_id$/;

const KIND_LABEL: Record<ContractKind, string> = { PURCHASE: '采购', SALES: '销售' };

export class ImportUndo {
  private columnsCache: Map<string, string[]> | null = null;

  constructor(private db: Database.Database, private deps: ImportDeps) {}

  // ==========================================================
  // 入口
  // ==========================================================
  private batch(id: number) {
    const b = this.db.prepare('SELECT * FROM import_batches WHERE id = ?').get(id) as any;
    if (!b) throw new FlowError(404, '导入记录不存在');
    return b;
  }

  check(batchId: number): ImportUndoCheck {
    const b = this.batch(batchId);
    if (b.undone_at) return { batch_id: b.id, kind: b.kind, can_undo: false, blockers: [`该批次已于 ${String(b.undone_at).slice(0, 10)} 撤销`], effects: [], notes: [] };
    const p = this.plan(b);
    return { batch_id: b.id, kind: b.kind, can_undo: p.blockers.length === 0, blockers: p.blockers, effects: p.effects, notes: p.notes };
  }

  undo(batchId: number, reason: string): ImportUndoResult {
    const text = String(reason ?? '').trim();
    if (!text) throw new FlowError(400, '请填写撤销原因');
    let out: ImportUndoResult | null = null;
    let after: (() => void) | undefined;
    this.db.transaction(() => {
      const b = this.batch(batchId);
      if (b.undone_at) throw new FlowError(409, '该批次已撤销');
      const p = this.plan(b);
      if (p.blockers.length) {
        const shown = p.blockers.slice(0, 10).join('；');
        throw new FlowError(409, `不能撤销：${shown}${p.blockers.length > 10 ? ` 等 ${p.blockers.length} 项` : ''}`, { blockers: p.blockers, effects: p.effects, notes: p.notes });
      }
      const docNos = p.apply(text);
      this.db.prepare('UPDATE import_batches SET undone_at = ?, undone_by = ?, undone_by_id = ?, undo_reason = ?, undo_doc_nos = ? WHERE id = ?')
        .run(nowIso(), actorName(), actorId(), text, docNos.length ? docNos.join(',') : null, b.id);
      after = p.after;
      out = { batch_id: b.id, kind: b.kind, can_undo: false, blockers: [], effects: p.effects, notes: p.notes, doc_nos: docNos };
    })();
    try {
      after?.();
    } catch (e) {
      console.error('撤销期初导入后续处理失败', e);
    }
    return out!;
  }

  private plan(b: any): UndoPlan {
    this.columnsCache = null;
    switch (b.kind as ImportKind) {
      case 'stock_serial': return this.planStockSerial(b);
      case 'stock_qty': return this.planStockQty(b);
      case 'installed': return this.planInstalled(b);
      case 'contracts': return this.planContracts(b);
      case 'products': return this.planProducts(b);
      case 'partners': return this.planPartners(b);
      default: throw new FlowError(400, '该类别不能撤销');
    }
  }

  // ==========================================================
  // 共用
  // ==========================================================
  private reasonText(b: any, reason: string) {
    return `撤销期初导入（批次 #${b.id}）：${reason}`;
  }

  /** 本批的期初单据（不含冲红单） */
  private docs(batchId: number, businessType: string): any[] {
    return this.db.prepare(`SELECT * FROM stock_documents WHERE ref_type = 'IMPORT_BATCH' AND ref_id = ? AND business_type = ? AND reversal_of_doc_id IS NULL ORDER BY id`).all(batchId, businessType) as any[];
  }

  private items(batchId: number, entityType: string, action?: string): any[] {
    return action
      ? (this.db.prepare('SELECT * FROM import_batch_items WHERE batch_id = ? AND entity_type = ? AND action = ? ORDER BY id').all(batchId, entityType, action) as any[])
      : (this.db.prepare('SELECT * FROM import_batch_items WHERE batch_id = ? AND entity_type = ? ORDER BY id').all(batchId, entityType) as any[]);
  }

  private hasTable(name: string) {
    return this.columns().has(name);
  }

  private columns(): Map<string, string[]> {
    if (this.columnsCache) return this.columnsCache;
    const map = new Map<string, string[]>();
    for (const t of this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string }>) {
      map.set(t.name, (this.db.prepare(`PRAGMA table_info("${t.name}")`).all() as Array<{ name: string }>).map((c) => c.name));
    }
    this.columnsCache = map;
    return map;
  }

  /** 按列名找引用：返回 id → [“表 n 条”] */
  private refs(pattern: RegExp, ids: number[], exclude: Set<string>): Map<number, string[]> {
    const out = new Map<number, string[]>();
    if (ids.length === 0) return out;
    const marks = ids.map(() => '?').join(',');
    for (const [table, cols] of this.columns()) {
      if (exclude.has(table)) continue;
      for (const col of cols.filter((c) => pattern.test(c))) {
        for (const r of this.db.prepare(`SELECT "${col}" AS id, COUNT(*) AS n FROM "${table}" WHERE "${col}" IN (${marks}) GROUP BY "${col}"`).all(...ids) as any[]) {
          const list = out.get(Number(r.id)) ?? [];
          list.push(`${tableLabel(table)} ${r.n} 条`);
          out.set(Number(r.id), list);
        }
      }
    }
    return out;
  }

  /** 设备导入后的业务：巡查养护、维修、退货、现场异常、安装验收（期初验收单除外） */
  private deviceActivity(d: any, ownAcceptances: number[] = []): string[] {
    const out: string[] = [];
    if (this.hasTable('inspection_records') && this.db.prepare(`SELECT 1 FROM inspection_records WHERE device_id = ? AND status <> 'VOID' LIMIT 1`).get(d.id)) out.push('已有巡查养护记录');
    if (this.db.prepare('SELECT 1 FROM repair_tickets WHERE device_sn = ? LIMIT 1').get(d.serial_number)) out.push('已有维修工单');
    if (this.db.prepare('SELECT 1 FROM return_orders WHERE device_sn = ? OR replacement_sn = ? LIMIT 1').get(d.serial_number, d.serial_number)) out.push('已有退货单');
    if (this.hasTable('site_issues') && this.db.prepare('SELECT 1 FROM site_issues WHERE device_id = ? LIMIT 1').get(d.id)) out.push('已有现场异常');
    if (this.hasTable('acceptances')) {
      const acc = (this.db.prepare(`SELECT a.id, a.acceptance_no FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = ? AND a.status <> 'VOID'`).all(d.id) as any[])
        .find((a) => !ownAcceptances.includes(a.id));
      if (acc) out.push(`已在安装验收单 ${acc.acceptance_no} 中`);
    }
    return out;
  }

  private logDevices(sns: string[], text: string) {
    for (const sn of sns) {
      const d = this.db.prepare('SELECT id FROM devices WHERE serial_number = ?').get(sn) as any;
      if (d) this.deps.log('DEVICE', d.id, text, 'UPDATE');
    }
  }

  // ==========================================================
  // 在库设备：期初入库单通用冲红（设备须仍在本批放的位置、没有后续单据和业务）
  // ==========================================================
  private planStockSerial(b: any): UndoPlan {
    const ledger = this.deps.ledger;
    const docs = this.docs(b.id, 'OPENING');
    const blockers: string[] = [];
    const effects: string[] = [];
    const sns: string[] = [];
    for (const doc of docs) {
      const r = ledger.reversalCheck(doc.id);
      const open = r.items.filter((i) => !i.reversed_at);
      for (const it of open) {
        sns.push(it.serial_number);
        if (!it.eligible) {
          blockers.push(`${it.serial_number}：${it.reason}`);
          continue;
        }
        const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(it.serial_number) as any;
        for (const a of this.deviceActivity(d)) blockers.push(`${it.serial_number}：${a}`);
      }
      if (open.length) effects.push(`冲红期初入库单 ${doc.doc_no}：${open.length} 台设备变为“已冲红”`);
    }
    return {
      blockers, effects, notes: [],
      apply: (reason) => {
        const text = this.reasonText(b, reason);
        const nos = docs.filter((d) => ledger.reversalCheck(d.id).items.some((i) => !i.reversed_at)).map((doc) => ledger.reverseDocument(doc.id, text).doc_no);
        this.logDevices(sns, text);
        return nos;
      },
    };
  }

  // ==========================================================
  // 数量库存：期初入库单通用冲红（余额须够，且不动其他合同的预留）
  // ==========================================================
  private planStockQty(b: any): UndoPlan {
    const ledger = this.deps.ledger;
    const docs = this.docs(b.id, 'OPENING');
    const blockers: string[] = [];
    const effects: string[] = [];
    for (const doc of docs) {
      const lines = this.db.prepare('SELECT * FROM stock_document_lines WHERE document_id = ? ORDER BY id').all(doc.id) as any[];
      let open = 0;
      for (const l of lines) {
        const remaining = Number(l.quantity) - Number(l.reversed_quantity || 0);
        if (remaining <= 1e-9) continue;
        open++;
        const place = l.warehouse || ledger.warehouse(l.warehouse_id)?.name || '';
        const have = ledger.balance(l.product_model_id, l.warehouse_id, l.bin_id ?? 0);
        if (have + 1e-9 < remaining) {
          blockers.push(`${l.product_name}（${place}）现有 ${have}，少于本批导入的 ${remaining}`);
          continue;
        }
        const reserved = ledger.reservedQty(l.product_model_id, l.warehouse_id);
        const total = ledger.balanceInWarehouse(l.product_model_id, l.warehouse_id);
        if (reserved > 1e-9 && total - remaining < reserved - 1e-9) blockers.push(`${l.product_name}（${place}）已预留 ${reserved}，撤销后余额不够预留`);
      }
      if (open) effects.push(`冲红期初入库单 ${doc.doc_no}：${open} 项数量余额减回`);
    }
    return {
      blockers, effects, notes: [],
      apply: (reason) => {
        const text = this.reasonText(b, reason);
        return docs.filter((d) => ledger.reversalCheck(d.id).qtyLines.some((q) => q.remaining > 0)).map((doc) => ledger.reverseDocument(doc.id, text).doc_no);
      },
    };
  }

  // ==========================================================
  // 医院在用设备：设备没有后续业务时，冲红期初在用出库单与期初入库单，设备“已冲红”、不再在用
  // ==========================================================
  private planInstalled(b: any): UndoPlan {
    const ledger = this.deps.ledger;
    const inDocs = this.docs(b.id, 'OPENING');
    const outDocs = this.docs(b.id, 'OPENING_OUT');
    const ownAcceptances = this.items(b.id, 'ACCEPTANCE').map((i) => Number(i.entity_id));
    const shipItems = this.items(b.id, 'SALES_CONTRACT_LINE', 'SHIP');
    const blockers: string[] = [];
    const effects: string[] = [];
    const notes: string[] = ['本批新建的安装位置保留'];

    const devices: any[] = [];
    for (const doc of inDocs) {
      for (const it of ledger.reversalCheck(doc.id).items) {
        if (it.reversed_at) continue;
        const d = this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(it.serial_number) as any;
        if (d) devices.push(d);
      }
    }
    // 出库单：设备须仍为本批出库后的“已售出”，之后没有其他单据
    const outEligible = new Map<string, { eligible: boolean; reason: string | null }>();
    for (const doc of outDocs) {
      for (const it of ledger.reversalCheck(doc.id).items) if (!it.reversed_at) outEligible.set(it.serial_number, { eligible: it.eligible, reason: it.reason });
    }
    for (const d of devices) {
      const out = outEligible.get(d.serial_number);
      if (!out) blockers.push(`${d.serial_number}：期初在用出库已被冲红`);
      else if (!out.eligible) blockers.push(`${d.serial_number}：${out.reason}`);
      for (const a of this.deviceActivity(d, ownAcceptances)) blockers.push(`${d.serial_number}：${a}`);
    }
    const acceptances = ownAcceptances.map((id) => this.db.prepare('SELECT * FROM acceptances WHERE id = ?').get(id) as any).filter(Boolean);
    for (const a of acceptances) if (a.status !== 'ACCEPTED') blockers.push(`期初验收单 ${a.acceptance_no} 已被撤销验收或改动`);

    const deviceIds = devices.map((d) => d.id as number);
    const marks = deviceIds.map(() => '?').join(',');
    const openPlans = deviceIds.length
      ? Number((this.db.prepare(`SELECT COUNT(*) AS n FROM maintenance_plans WHERE device_id IN (${marks}) AND status IN ('PENDING', 'OVERDUE')`).get(...deviceIds) as any).n)
      : 0;
    // 合同已出库减回
    const byContract = new Map<number, { no: string; qty: number }>();
    for (const s of shipItems) {
      const line = this.db.prepare('SELECT l.contract_id, c.contract_no FROM sales_contract_lines l JOIN sales_contracts c ON c.id = l.contract_id WHERE l.id = ?').get(s.entity_id) as any;
      if (!line) continue;
      const g = byContract.get(line.contract_id) ?? { no: line.contract_no, qty: 0 };
      g.qty += Number(s.quantity || 0);
      byContract.set(line.contract_id, g);
    }

    if (devices.length) effects.push(`冲红期初在用出库单 ${outDocs.map((d) => d.doc_no).join('、')} 与期初入库单 ${inDocs.map((d) => d.doc_no).join('、')}：${devices.length} 台设备变为“已冲红”，不再在用`);
    if (openPlans) effects.push(`取消未完成的巡查养护计划 ${openPlans} 条`);
    if (acceptances.length) effects.push(`作废期初验收单 ${acceptances.map((a) => a.acceptance_no).join('、')}`);
    for (const g of byContract.values()) effects.push(`销售合同 ${g.no} 已出库减 ${g.qty}`);

    return {
      blockers, effects, notes,
      apply: (reason) => {
        const text = this.reasonText(b, reason);
        const nos: string[] = [];
        // 1. 先冲红出库（设备回到默认总仓在库），再冲红期初入库（设备“已冲红”）
        for (const doc of outDocs) {
          if (ledger.reversalCheck(doc.id).items.some((i) => !i.reversed_at)) nos.push(ledger.reverseDocument(doc.id, text).doc_no);
        }
        for (const doc of inDocs) {
          const lines = ledger.documentLines(doc.id).filter((l: any) => l.serial_numbers.length > 0);
          if (lines.length === 0) continue;
          const posted = ledger.postStockDocument({
            prefix: 'RV', business_type: 'OPENING_REVERSAL', direction: 'OUT', remarks: `冲红 ${doc.doc_no}：${text}`,
            ref_type: 'IMPORT_BATCH', ref_id: b.id, reversal_of_doc_id: doc.id, reversal_reason: text,
            lines: lines.map((l: any) => ({ product_id: l.product_model_id, serial_numbers: l.serial_numbers, from: { warehouse_id: l.warehouse_id, bin_id: l.bin_id ?? 0 }, to: null, out_status: 'REVERSED' })),
          });
          const stamp = nowIso();
          for (const l of lines) this.db.prepare('UPDATE stock_document_line_items SET reversed_at = ? WHERE document_line_id = ? AND reversed_at IS NULL').run(stamp, l.id);
          this.db.prepare('UPDATE stock_documents SET reversed = 1 WHERE id = ?').run(doc.id);
          nos.push(posted.doc_no);
        }
        // 2. 设备不再在用：清掉运行状态、安装位置、投用与保修、合同关联；未完成的计划取消
        if (deviceIds.length) {
          this.db.prepare(`
            UPDATE devices SET operation_status = NULL, site_location_id = NULL, commissioned_at = NULL, trial_started_at = NULL, suspended_at = NULL, suspend_reason = NULL,
              expected_resume_at = NULL, warranty_end_date = NULL, sales_contract_id = NULL, current_company_name = NULL
            WHERE id IN (${marks})
          `).run(...deviceIds);
          this.db.prepare(`UPDATE maintenance_plans SET status = 'CANCELLED', cancel_reason = ? WHERE device_id IN (${marks}) AND status IN ('PENDING', 'OVERDUE')`).run(text, ...deviceIds);
          this.logDevices(devices.map((d) => d.serial_number), text);
        }
        // 3. 期初验收单作废
        for (const a of acceptances) {
          this.db.prepare(`UPDATE acceptances SET status = 'VOID', revoked_at = ?, revoke_reason = ? WHERE id = ?`).run(nowIso(), text, a.id);
          this.db.prepare('INSERT INTO acceptance_logs (acceptance_id, action, operator_id, operator, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(a.id, 'VOID', actorId(), actorName(), text, nowIso());
        }
        // 4. 合同已出库与期初下限一起减回
        for (const s of shipItems) {
          const q = Number(s.quantity || 0);
          this.db.prepare('UPDATE sales_contract_lines SET shipped_quantity = MAX(0, COALESCE(shipped_quantity, 0) - ?), opening_shipped_quantity = MAX(0, COALESCE(opening_shipped_quantity, 0) - ?) WHERE id = ?').run(q, q, s.entity_id);
        }
        for (const [id, g] of byContract) this.deps.log('SALES_CONTRACT', id, `${text}（已出库减 ${g.qty}）`, 'UPDATE');
        return nos;
      },
      after: () => {
        for (const id of byContract.keys()) this.deps.flow.recheckAuto('SALES', id);
        this.deps.flow.flushRechecks();
      },
    };
  }

  // ==========================================================
  // 未执行完的合同：导入后没有执行、收付款与人工办理时，冲销期初收付款 / 发票，经流程作废
  // ==========================================================
  private contractsOf(b: any): Array<{ type: ContractKind; id: number }> {
    const items = [...this.items(b.id, 'PURCHASE_CONTRACT'), ...this.items(b.id, 'SALES_CONTRACT')];
    if (items.length) return items.map((i) => ({ type: i.entity_type === 'PURCHASE_CONTRACT' ? 'PURCHASE' : 'SALES', id: Number(i.entity_id) }));
    // 撤销功能之前导入的批次：按导入时写的合同操作日志找
    return (this.db.prepare(`SELECT entity_type, entity_id FROM operation_logs WHERE entity_type IN ('PURCHASE_CONTRACT', 'SALES_CONTRACT') AND description = ? ORDER BY id`).all(`期初导入（批次 #${b.id}）`) as any[])
      .map((r) => ({ type: r.entity_type === 'PURCHASE_CONTRACT' ? 'PURCHASE' : 'SALES', id: Number(r.entity_id) }));
  }

  private planContracts(b: any): UndoPlan {
    const blockers: string[] = [];
    const effects: string[] = [];
    const notes: string[] = ['合同的附件、备注与操作日志保留'];
    const list: Array<{ type: ContractKind; c: any; finance: Array<{ table: string; row: any }> }> = [];
    for (const { type, id } of this.contractsOf(b)) {
      const isPurchase = type === 'PURCHASE';
      const table = isPurchase ? 'purchase_contracts' : 'sales_contracts';
      const c = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as any;
      if (!c) continue;
      const name = `${KIND_LABEL[type]}合同 ${c.contract_no}`;
      const status = String(c.audit_status || 'DRAFT');
      if (status === 'VOID') {
        blockers.push(`${name} 已作废`);
        continue;
      }
      // 出入库单据（冲红抵消了的不算）
      for (const doc of this.db.prepare(`SELECT * FROM stock_documents WHERE contract_type = ? AND contract_id = ? AND reversal_of_doc_id IS NULL ORDER BY id`).all(type, id) as any[]) {
        const openSerial = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM stock_document_line_items i JOIN stock_document_lines l ON l.id = i.document_line_id WHERE l.document_id = ? AND i.reversed_at IS NULL`).get(doc.id) as any).n);
        const openQty = Number((this.db.prepare(`
          SELECT COUNT(*) AS n FROM stock_document_lines l WHERE l.document_id = ? AND NOT EXISTS (SELECT 1 FROM stock_document_line_items i WHERE i.document_line_id = l.id)
            AND l.quantity - COALESCE(l.reversed_quantity, 0) > 1e-9
        `).get(doc.id) as any).n);
        if (openSerial || openQty) blockers.push(`${name} 已有${doc.direction === 'IN' ? '入库' : '出库'}单据 ${doc.doc_no}`);
      }
      // 执行数量与期初值不同（导入后有执行）
      const lineTable = isPurchase ? 'purchase_contract_lines' : 'sales_contract_lines';
      const col = isPurchase ? 'delivered_quantity' : 'shipped_quantity';
      for (const l of this.db.prepare(`SELECT product_name, ${col} AS done, opening_${col} AS opening FROM ${lineTable} WHERE contract_id = ?`).all(id) as any[]) {
        if (Math.abs(Number(l.done || 0) - Number(l.opening || 0)) > 1e-9) blockers.push(`${name} ${l.product_name || ''}已${isPurchase ? '入库' : '出库'} ${l.done}，与导入时的 ${l.opening} 不同`);
      }
      const deviceCount = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE ${isPurchase ? 'purchase_contract_id' : 'sales_contract_id'} = ? AND status_id <> 'REVERSED'`).get(id) as any).n);
      if (deviceCount) blockers.push(`${name} 关联设备 ${deviceCount} 台${isPurchase ? '' : '（先撤销医院在用设备的导入）'}`);
      // 收付款、发票：只有期初记录（及其冲销）
      const finance: Array<{ table: string; row: any }> = [];
      const financeTables = isPurchase ? ['payment_records'] : ['receipt_records'];
      for (const t of financeTables) {
        const rows = this.db.prepare(`SELECT * FROM ${t} WHERE contract_id = ? ORDER BY id`).all(id) as any[];
        for (const r of rows) {
          const kind = r.record_kind || 'NORMAL';
          if (kind === 'OPENING') finance.push({ table: t, row: r });
          else if (!(kind === 'REVERSAL' && rows.some((o) => o.id === r.reversal_of_id && o.record_kind === 'OPENING'))) {
            blockers.push(`${name} 已有${isPurchase ? '付款' : '收款'}记录 #${r.id}`);
          }
        }
      }
      const invoices = this.db.prepare('SELECT * FROM invoice_records WHERE contract_type = ? AND contract_id = ? ORDER BY id').all(type, id) as any[];
      for (const r of invoices) {
        const kind = r.record_kind || 'NORMAL';
        if (kind === 'OPENING') finance.push({ table: 'invoice_records', row: r });
        else if (!(kind === 'REVERSAL' && invoices.some((o) => o.id === r.reversal_of_id && o.record_kind === 'OPENING'))) blockers.push(`${name} 已有发票 ${r.invoice_no}`);
      }
      if (Number((this.db.prepare('SELECT COUNT(*) AS n FROM contract_change_requests WHERE contract_type = ? AND contract_id = ?').get(type, id) as any).n)) blockers.push(`${name} 有变更 / 终止申请`);
      for (const t of this.db.prepare(`
        SELECT DISTINCT step_name FROM contract_flow_tasks WHERE contract_type = ? AND contract_id = ?
          AND ((step_kind = 'HANDLE' AND status IN ('DONE', 'OFFLINE', 'SKIPPED', 'RETURNED', 'REJECTED')) OR (step_kind = 'AUTO' AND status IN ('MANUAL_CONFIRMED', 'SKIPPED', 'OFFLINE')))
      `).all(type, id) as any[]) blockers.push(`${name} 流程环节“${t.step_name}”已有人办理`);
      if (!isPurchase) {
        if (this.hasTable('acceptances')) {
          const acc = this.db.prepare(`SELECT acceptance_no FROM acceptances WHERE sales_contract_id = ? AND status <> 'VOID' LIMIT 1`).get(id) as any;
          if (acc) blockers.push(`${name} 有安装验收单 ${acc.acceptance_no}`);
        }
        if (this.db.prepare(`SELECT 1 FROM stock_reservations WHERE contract_id = ? AND status = 'ACTIVE' LIMIT 1`).get(id)) blockers.push(`${name} 有库存预留，请先释放`);
      }
      list.push({ type, c, finance });
      const open = finance.filter((f) => !f.row.reversed_by_id);
      effects.push(`${name} 作废${open.length ? `，期初${open.map((f) => (f.table === 'invoice_records' ? '发票' : isPurchase ? '付款' : '收款')).join('、')}追加冲销记录` : ''}；编号改为 ${c.contract_no}-撤销${b.id}（原编号可重新导入）`);
    }
    if (list.length === 0 && blockers.length === 0) blockers.push('找不到本批导入的合同');
    return {
      blockers, effects, notes,
      apply: (reason) => {
        const text = this.reasonText(b, reason);
        const today = localDate(Date.now());
        for (const { type, c, finance } of list) {
          const isPurchase = type === 'PURCHASE';
          const entity = isPurchase ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
          // 1. 期初收付款、发票：追加冲销（负数）记录，原记录标记已冲销
          for (const { table, row } of finance) {
            if (row.reversed_by_id) continue;
            let newId = 0;
            if (table === 'payment_records') {
              newId = Number(this.db.prepare(`
                INSERT INTO payment_records (contract_id, amount, payment_date, payment_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?)
              `).run(row.contract_id, -row.amount, today, row.payment_method, row.bank_info, `冲销付款记录 #${row.id}：${text}`, actorName(), actorId(), row.term_id, row.id, text).lastInsertRowid);
            } else if (table === 'receipt_records') {
              newId = Number(this.db.prepare(`
                INSERT INTO receipt_records (contract_id, amount, receipt_date, receipt_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason, confirm_status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?, 'CONFIRMED')
              `).run(row.contract_id, -row.amount, today, row.receipt_method, row.bank_info, `冲销收款记录 #${row.id}：${text}`, actorName(), actorId(), row.term_id, row.id, text).lastInsertRowid);
            } else {
              const red = `${row.invoice_no}-红冲`;
              newId = Number(this.db.prepare(`
                INSERT INTO invoice_records (contract_id, contract_type, invoice_no, amount, invoice_date, invoice_type, remarks, operator, operator_id, created_at, term_id, record_kind, reversal_of_id, reversal_reason, red_invoice_no)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'REVERSAL', ?, ?, ?)
              `).run(row.contract_id, row.contract_type, red, -row.amount, today, row.invoice_type, `红冲发票 ${row.invoice_no}：${text}`, actorName(), actorId(), row.term_id, row.id, text, red).lastInsertRowid);
            }
            this.db.prepare(`UPDATE ${table} SET reversed_by_id = ?, reversed_at = ?, reversal_reason = ? WHERE id = ?`).run(newId, nowIso(), text, row.id);
          }
          this.deps.syncAggregates(type, c.id);
          // 2. 期初执行数量清零（期初值与它带来的执行数量一起撤回）
          const lineTable = isPurchase ? 'purchase_contract_lines' : 'sales_contract_lines';
          const col = isPurchase ? 'delivered_quantity' : 'shipped_quantity';
          this.db.prepare(`UPDATE ${lineTable} SET ${col} = MAX(0, COALESCE(${col}, 0) - COALESCE(opening_${col}, 0)), opening_${col} = 0 WHERE contract_id = ? AND COALESCE(opening_${col}, 0) > 0`).run(c.id);
          // 3. 让出合同编号（编号唯一），原编号可以重新导入
          let newNo = `${c.contract_no}-撤销${b.id}`;
          const table = isPurchase ? 'purchase_contracts' : 'sales_contracts';
          for (let n = 2; this.db.prepare(`SELECT 1 FROM ${table} WHERE contract_no = ?`).get(newNo); n++) newNo = `${c.contract_no}-撤销${b.id}-${n}`;
          this.db.prepare(`UPDATE ${table} SET contract_no = ? WHERE id = ?`).run(newNo, c.id);
          this.deps.log(entity, c.id, `${text}；合同编号 ${c.contract_no} 改为 ${newNo}`, 'UPDATE');
          // 4. 经流程作废（审核状态 → 作废，留版本，流程取消）
          this.deps.flow.voidImported(type, c.id, reason);
        }
        return [];
      },
    };
  }

  // ==========================================================
  // 物料：删除本批新建且没有被引用的；更新不还原
  // ==========================================================
  private planProducts(b: any): UndoPlan {
    const created = this.items(b.id, 'PRODUCT', 'CREATE');
    const updated = this.items(b.id, 'PRODUCT', 'UPDATE');
    const blockers: string[] = [];
    const notes: string[] = [];
    if (updated.length) notes.push(`本批更新的 ${updated.length} 条物料不还原`);
    if (created.length === 0 && Number(b.created_count) > 0) blockers.push('该批次导入时没有记录新增明细（早于撤销功能），不能撤销');
    const products = created.map((i) => this.db.prepare('SELECT id, model_code, model_name FROM products WHERE id = ?').get(i.entity_id) as any).filter(Boolean);
    const ids = products.map((p) => Number(p.id));
    const refs = this.refs(PRODUCT_REF_COLUMN, ids, new Set(['products', 'import_batch_items']));
    // BOM 引用
    const boms = this.db.prepare(`SELECT model_code, bom FROM products WHERE bom IS NOT NULL AND bom <> '[]'`).all() as any[];
    for (const p of products) {
      const list = refs.get(p.id) ?? [];
      const inBom = boms.filter((x) => {
        try {
          return (JSON.parse(x.bom) as any[]).some((m) => Number(m?.material_id) === Number(p.id));
        } catch {
          return false;
        }
      });
      if (inBom.length) list.push(`物料清单（${inBom.map((x) => x.model_code).join('、')}）`);
      if (list.length) blockers.push(`物料 ${p.model_code} 已被引用：${list.join('、')}`);
    }
    const effects = products.length ? [`删除本批新增的物料 ${products.length} 条：${products.slice(0, 20).map((p) => p.model_code).join('、')}${products.length > 20 ? ' 等' : ''}`] : ['本批没有新增的物料，只标记为已撤销'];
    return {
      blockers, effects, notes,
      apply: () => {
        if (ids.length) this.db.prepare(`DELETE FROM products WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
        return [];
      },
    };
  }

  // ==========================================================
  // 合作伙伴与医院：删除本批新建且没有被引用的（连同本批建的所属客户关联、医院运维档案）；更新不还原
  // ==========================================================
  private planPartners(b: any): UndoPlan {
    const created = this.items(b.id, 'COMPANY', 'CREATE');
    const updated = this.items(b.id, 'COMPANY', 'UPDATE');
    const batchLinks = new Set(this.items(b.id, 'TERMINAL_CUSTOMER_LINK', 'CREATE').map((i) => Number(i.entity_id)));
    const blockers: string[] = [];
    const notes: string[] = [];
    if (updated.length) notes.push(`本批更新的 ${updated.length} 条合作伙伴不还原（含对已有医院追加的所属客户、运维档案）`);
    if (created.length === 0 && Number(b.created_count) > 0) blockers.push('该批次导入时没有记录新增明细（早于撤销功能），不能撤销');
    const companies = created.map((i) => this.db.prepare('SELECT id, name, type_code FROM companies WHERE id = ?').get(i.entity_id) as any).filter(Boolean);
    const ids = companies.map((c) => Number(c.id));
    const idSet = new Set(ids);
    const refs = this.refs(COMPANY_REF_COLUMN, ids, new Set(['companies', 'terminal_customer_links', 'terminal_customers', 'site_profiles', 'import_batch_items']));
    const scopes = this.hasTable('user_data_scopes') && ids.length
      ? (this.db.prepare(`SELECT ref_id, COUNT(*) AS n FROM user_data_scopes WHERE scope_type IN ('CUSTOMER', 'TERMINAL_CUSTOMER', 'SUPPLIER', 'COMPANY') AND ref_id IN (${ids.map(() => '?').join(',')}) GROUP BY ref_id`).all(...ids) as any[])
      : [];
    for (const c of companies) {
      const list = [...(refs.get(c.id) ?? [])];
      const scope = scopes.find((s) => Number(s.ref_id) === c.id);
      if (scope) list.push(`用户数据范围 ${scope.n} 条`);
      // 导入之后加的关联（不是本批建的，另一端也不是本批新建的）
      for (const l of this.db.prepare('SELECT l.*, t.name AS t_name, cu.name AS c_name FROM terminal_customer_links l JOIN companies t ON t.id = l.terminal_customer_id JOIN companies cu ON cu.id = l.customer_id WHERE l.terminal_customer_id = ? OR l.customer_id = ?').all(c.id, c.id) as any[]) {
        const other = l.terminal_customer_id === c.id ? l.customer_id : l.terminal_customer_id;
        if (!batchLinks.has(l.id) && !idSet.has(other)) list.push(`关联 ${l.terminal_customer_id === c.id ? `客户“${l.c_name}”` : `医院“${l.t_name}”`}`);
      }
      if (list.length) blockers.push(`${c.name} 已被引用：${list.join('、')}`);
    }
    const effects = companies.length ? [`删除本批新增的合作伙伴 ${companies.length} 条：${companies.slice(0, 20).map((c) => c.name).join('、')}${companies.length > 20 ? ' 等' : ''}（连同其所属客户关联、医院运维档案）`] : ['本批没有新增的合作伙伴，只标记为已撤销'];
    return {
      blockers, effects, notes,
      apply: () => {
        if (ids.length === 0) return [];
        const marks = ids.map(() => '?').join(',');
        const touched = (this.db.prepare(`SELECT DISTINCT terminal_customer_id AS id FROM terminal_customer_links WHERE customer_id IN (${marks}) AND terminal_customer_id NOT IN (${marks})`).all(...ids, ...ids) as any[]).map((r) => Number(r.id));
        this.db.prepare(`DELETE FROM terminal_customer_links WHERE terminal_customer_id IN (${marks}) OR customer_id IN (${marks})`).run(...ids, ...ids);
        if (this.hasTable('site_profiles')) this.db.prepare(`DELETE FROM site_profiles WHERE terminal_customer_id IN (${marks})`).run(...ids);
        this.db.prepare(`DELETE FROM companies WHERE id IN (${marks})`).run(...ids);
        // 已有医院失去了主客户：最早的关联设为主客户
        for (const t of touched) {
          if (this.db.prepare('SELECT 1 FROM terminal_customer_links WHERE terminal_customer_id = ? AND is_primary = 1').get(t)) continue;
          const first = this.db.prepare('SELECT id FROM terminal_customer_links WHERE terminal_customer_id = ? ORDER BY id LIMIT 1').get(t) as any;
          if (first) this.db.prepare('UPDATE terminal_customer_links SET is_primary = 1 WHERE id = ?').run(first.id);
        }
        return [];
      },
    };
  }
}
