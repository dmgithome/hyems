// --------------------------------------------
// 合同执行：采购入库、销售出库（S5 经库存账；WP4 支持一次提交合同的多行）
// 单行接口（/inbound、/outbound，手机端与旧页面在用）与整单接口（/inbound-batch、/outbound-batch）共用这里的逐行校验；
// 整单：全部行校验通过后在一个短事务内写一张多行库存单据，任一行不通过整单不写；提交成功后重判一次自动环节。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { duplicateSerialMessage, INBOUND_REUSABLE_STATUSES } from '../../shared/domain/serialEntry';
import { FlowError } from '../flow/common';
import { applyContractWarrantyOnAcceptance } from '../warranty';
import { localDate } from '../../shared/domain/workCalendar';
import type { Ledger, LedgerLine, WarehouseRow } from '../warehouse/ledger';
import type { WarehouseService } from '../warehouse/service';
import { readSerialFacts } from '../warehouse/lookup';

type Kind = 'PURCHASE' | 'SALES';

export interface StockExecLineInput {
  contract_line_id: number;
  serial_numbers?: string[] | null;
  quantity?: number | null;
  warehouse_id?: number | null;
  /** 旧接口按名称传仓库 */
  warehouse?: string | null;
  bin_id?: number | null;
}

export interface StockExecInput {
  lines: StockExecLineInput[];
  remarks?: string | null;
}

export interface ContractExecDeps {
  db: Database.Database;
  /** 仓储模块（在 server.ts 中晚于本模块创建，调用时再取） */
  warehouse(): { ledger: Ledger; wh: WarehouseService };
  /** 执行门禁：合同须已审核（S2） */
  operationalBlock(type: Kind, contract: any, operation: string): string | null;
  /** S6：有终端客户的销售出库，设备进入“待安装” */
  onShipped(serials: string[]): void;
  /** 执行数量变化后重新判断自动环节 */
  recheck(type: Kind, contractId: number): void;
}

interface InboundPlan {
  line: any;
  product: any;
  isSerial: boolean;
  sns: string[];
  qty: number;
  target: WarehouseRow;
  bin: number;
}

type OutboundPlan =
  | { kind: 'QTY'; line: any; product: any; qty: number; from: WarehouseRow; bin: number }
  | { kind: 'SERIAL'; line: any; product: any; qty: number; devices: any[]; sns: string[] };

const cleanSerials = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map((s) => String(s ?? '').trim()).filter(Boolean) : []);

/** 整单中没有填写的行（无序列号、数量不大于 0）跳过 */
const isEmptyLine = (l: StockExecLineInput) => cleanSerials(l.serial_numbers).length === 0 && !(Number(l.quantity) > 0);

export class ContractStockExec {
  constructor(private deps: ContractExecDeps) {}

  private get db() {
    return this.deps.db;
  }

  /** 合同存在且可执行（入库 / 出库） */
  requireContract(type: Kind, contractId: number, operation: string) {
    const c = this.db.prepare(`SELECT * FROM ${type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts'} WHERE id = ?`).get(contractId) as any;
    if (!c) throw new FlowError(404, type === 'PURCHASE' ? '采购合同不存在' : '销售合同不存在');
    const blocked = this.deps.operationalBlock(type, c, operation);
    if (blocked) throw new FlowError(409, blocked);
    return c;
  }

  /**
   * 逐行校验：单行时原样抛出该行的错误；多行时汇总每行的错误（“第 n 行 物料：原因”），状态码取第一个错误的。
   * 填写为空的行（整单）跳过；一行都没填时 400。
   */
  private planAll<T>(type: Kind, input: StockExecInput, batch: boolean, plan: (l: StockExecLineInput, ctx: { usedSerials: Set<string> }) => T): T[] {
    const lines = (Array.isArray(input.lines) ? input.lines : []).filter((l) => !batch || !isEmptyLine(l));
    if (lines.length === 0) throw new FlowError(400, batch ? '请至少填写一行的序列号或数量' : '请提供序列号或数量');
    const ids = lines.map((l) => Number(l.contract_line_id));
    const dupLine = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dupLine) throw new FlowError(400, '同一合同明细行请合并在一行填写');
    const usedSerials = new Set<string>();
    const plans: T[] = [];
    const errors: Array<{ index: number; contract_line_id: number; status: number; message: string }> = [];
    lines.forEach((l, i) => {
      try {
        plans.push(plan(l, { usedSerials }));
      } catch (e: any) {
        if (!(e instanceof FlowError) || !batch) throw e;
        errors.push({ index: i + 1, contract_line_id: Number(l.contract_line_id), status: e.status, message: e.message });
      }
    });
    if (errors.length) {
      const label = (e: (typeof errors)[number]) => {
        const name = this.lineProductName(type, e.contract_line_id);
        return `第 ${e.index} 行${name ? ` ${name}` : ''}：${e.message}`;
      };
      throw new FlowError(errors[0].status, errors.map(label).join('；'), errors);
    }
    return plans;
  }

  private lineProductName(type: Kind, lineId: number): string | null {
    const table = type === 'PURCHASE' ? 'purchase_contract_lines' : 'sales_contract_lines';
    const r = this.db.prepare(`SELECT p.model_name FROM ${table} l JOIN products p ON p.id = l.product_model_id WHERE l.id = ?`).get(lineId) as any;
    return r?.model_name ?? null;
  }

  /** 本次多行之间不能填同一个 SN */
  private claimSerials(sns: string[], used: Set<string>) {
    const again = sns.filter((sn) => used.has(sn));
    if (again.length) throw new FlowError(400, `以下 SN 在多行中重复填写：${again.join(', ')}`);
    sns.forEach((sn) => used.add(sn));
  }

  // ==========================================================
  // 采购入库
  // ==========================================================
  private planInbound(contractId: number, input: StockExecLineInput, usedSerials: Set<string>): InboundPlan {
    const { ledger } = this.deps.warehouse();
    const line = this.db.prepare('SELECT * FROM purchase_contract_lines WHERE id = ? AND contract_id = ?').get(Number(input.contract_line_id), contractId) as any;
    if (!line) throw new FlowError(404, '采购合同明细行不存在');
    const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_model_id) as any;
    if (!product) throw new FlowError(404, '指定的产品型号不存在');
    const isSerial = (product.track_mode || 'SERIAL') === 'SERIAL';
    const remaining = Math.max(0, Number(line.quantity || 0) - Number(line.delivered_quantity || 0));

    let sns: string[] = [];
    let qty = 0;
    if (isSerial) {
      const raw = cleanSerials(input.serial_numbers);
      if (raw.length === 0) throw new FlowError(400, '请至少提供一个设备 SN');
      sns = Array.from(new Set(raw));
      if (sns.length !== raw.length) throw new FlowError(400, 'SN 列表中存在重复值，请检查后重试');
      this.claimSerials(sns, usedSerials);
      // 已冲红、已退供应商的设备档案可复用（S3 需求 5.4、S5 退回供应商后重新到货），其他状态按“SN 已存在”拒绝，并说明被谁占用（E4）
      const facts = readSerialFacts(this.db, sns);
      const blocked = sns.map((sn) => facts.get(sn)).filter((f) => f && !INBOUND_REUSABLE_STATUSES.includes(String(f.status_id)));
      if (blocked.length) throw new FlowError(409, duplicateSerialMessage(blocked as any[]));
      qty = sns.length;
    } else {
      if (cleanSerials(input.serial_numbers).length > 0) throw new FlowError(400, `${product.model_name}按数量管理，请填写数量`);
      qty = Number(input.quantity);
      if (!(qty > 0)) throw new FlowError(400, '入库数量必须大于 0');
    }
    // 不得超过合同明细计划数量（防止执行层超过计划层）
    if (qty > remaining) throw new FlowError(409, isSerial ? `入库数量超过合同明细剩余数量（剩余 ${remaining} 台）` : `入库数量超过合同明细剩余数量（剩余 ${remaining}）`);

    const target = ledger.resolveWarehouse(input);
    if (!target.counts_available || target.status !== 'ACTIVE') throw new FlowError(400, `不能直接入库到${target.name}，请选择总仓或现场备件仓`);
    const bin = ledger.requireBin(target.id, input.bin_id ?? null);
    return { line, product, isSerial, sns, qty, target, bin };
  }

  /** 采购入库：lines 为一行时即单行接口；batch = true 时空行跳过、错误按行汇总 */
  purchaseInbound(contractId: number, input: StockExecInput, opts: { batch?: boolean } = {}) {
    const contract = this.requireContract('PURCHASE', contractId, '入库');
    const { ledger, wh } = this.deps.warehouse();
    const plans = this.planAll('PURCHASE', input, Boolean(opts.batch), (l, ctx) => this.planInbound(contractId, l, ctx.usedSerials));
    // 到货需验收（S5）：先进待检区，验收合格后再移入目标仓库
    const inspection = wh.arrivalInspectionOn();
    const inspectPlace = inspection ? { warehouse_id: ledger.systemWarehouse('INSPECTION').id, bin_id: 0 } : null;
    const targets = Array.from(new Set(plans.map((p) => p.target.name)));
    const remarks = [String(input.remarks ?? '').trim(), inspection ? `到货待检，验收后放入${targets.join('、')}` : ''].filter(Boolean).join('；');
    let posted = { id: 0, doc_no: '' };
    this.db.transaction(() => {
      posted = ledger.postStockDocument({
        prefix: 'PI', business_type: 'PURCHASE_IN', direction: 'IN',
        contract_id: contractId, contract_type: 'PURCHASE', company_id: contract.supplier_id || null, company_name: contract.supplier_name || null,
        remarks,
        lines: plans.map((p): LedgerLine => ({
          product_id: p.product.id, contract_line_id: p.line.id, from: null, to: inspectPlace ?? { warehouse_id: p.target.id, bin_id: p.bin },
          serial_numbers: p.isSerial ? p.sns : undefined, quantity: p.isSerial ? undefined : p.qty,
          create_devices: p.isSerial ? { model_name: p.product.model_name, model_code: p.product.model_code ?? null, purchase_contract_id: contractId, source: 'PURCHASE' } : undefined,
        })),
      });
      const upd = this.db.prepare('UPDATE purchase_contract_lines SET delivered_quantity = COALESCE(delivered_quantity, 0) + ? WHERE id = ?');
      for (const p of plans) {
        if (inspection) wh.createInspectionLines(posted.id, contractId, p.line.id, p.product.id, { serials: p.isSerial ? p.sns : undefined, quantity: p.isSerial ? undefined : p.qty, intendedWarehouseId: p.target.id });
        // 合同明细已入库数量（含待检）：从单据汇总的执行结果
        upd.run(p.qty, p.line.id);
      }
      // 未开启到货验收时，采购入库即验收合格，自动按合同维保期限起算维保期
      if (!inspection) {
        applyContractWarrantyOnAcceptance(this.db, 'PURCHASE', contractId, localDate(Date.now()));
      }
    })();
    this.deps.recheck('PURCHASE', contractId);
    return {
      success: true, count: plans.reduce((s, p) => s + p.qty, 0), doc_no: posted.doc_no, doc_id: posted.id, inspection,
      lines: plans.map((p) => ({ contract_line_id: p.line.id, product_name: p.product.model_name, quantity: p.qty, serial_numbers: p.sns })),
    };
  }

  // ==========================================================
  // 销售出库
  // ==========================================================
  private planOutbound(contractId: number, input: StockExecLineInput, ctx: { usedSerials: Set<string>; usedQty: Map<string, number> }): OutboundPlan {
    const { ledger } = this.deps.warehouse();
    const line = this.db.prepare('SELECT * FROM sales_contract_lines WHERE id = ? AND contract_id = ?').get(Number(input.contract_line_id), contractId) as any;
    if (!line) throw new FlowError(404, '销售合同明细行不存在');
    const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_model_id) as any;
    if (!product) throw new FlowError(404, '指定的产品型号不存在');
    const isSerial = (product.track_mode || 'SERIAL') === 'SERIAL';
    const remaining = Math.max(0, Number(line.quantity || 0) - Number(line.shipped_quantity || 0));

    if (!isSerial) {
      if (cleanSerials(input.serial_numbers).length > 0) throw new FlowError(400, `${product.model_name}按数量管理，请填写数量`);
      const qty = Number(input.quantity);
      if (!(qty > 0)) throw new FlowError(400, '出库数量必须大于 0');
      if (qty > remaining) throw new FlowError(409, `出库数量超过合同明细剩余数量（剩余 ${remaining}）`);
      const from = ledger.resolveWarehouse({ warehouse_id: input.warehouse_id });
      if (!from.counts_available) throw new FlowError(409, `${from.name}的库存暂不可用`);
      const bin = ledger.requireBin(from.id, input.bin_id ?? null);
      // 可用 = 余额 − 其他合同的预留（本合同预留的可以出）；同一张单里同一物料同一仓库的多行合并计算
      const key = `${product.id}:${from.id}`;
      const available = ledger.availableQty(product.id, from.id, contractId) - (ctx.usedQty.get(key) ?? 0);
      if (qty > available) throw new FlowError(409, `${product.model_name}在${from.name}可用只有 ${Math.max(0, available)}（其余已预留给其他合同）`);
      ctx.usedQty.set(key, (ctx.usedQty.get(key) ?? 0) + qty);
      return { kind: 'QTY', line, product, qty, from, bin };
    }

    const raw = cleanSerials(input.serial_numbers);
    if (raw.length === 0) throw new FlowError(400, '请至少提供一个设备 SN');
    const sns = Array.from(new Set(raw));
    if (sns.length !== raw.length) throw new FlowError(400, 'SN 列表中存在重复值，请检查后重试');
    this.claimSerials(sns, ctx.usedSerials);
    const devices = this.db.prepare(`SELECT * FROM devices WHERE serial_number IN (${sns.map(() => '?').join(',')})`).all(...sns) as any[];
    if (devices.length !== sns.length) {
      const found = new Set(devices.map((d) => d.serial_number));
      throw new FlowError(404, `以下 SN 未找到对应设备: ${sns.filter((sn) => !found.has(sn)).join(', ')}`);
    }
    const notStock = devices.filter((d) => d.status_id !== 'STOCK');
    if (notStock.length) throw new FlowError(409, `以下 SN 当前不在在库状态，无法出库: ${notStock.map((d) => d.serial_number).join(', ')}`);
    // 设备型号必须与合同明细行一致
    const wrongModel = devices.filter((d) => Number(d.product_model_id) !== Number(line.product_model_id));
    if (wrongModel.length) throw new FlowError(409, `以下 SN 型号与合同明细不一致，无法出库: ${wrongModel.map((d) => d.serial_number).join(', ')}`);
    if (sns.length > remaining) throw new FlowError(409, `出库数量超过合同明细剩余数量（剩余 ${remaining} 台）`);
    // S5：所在仓库计入可用（不在待检、不合格、维修、在途），且未预留给其他合同
    ledger.assertUsable(sns, contractId);
    return { kind: 'SERIAL', line, product, qty: sns.length, devices, sns };
  }

  /** 销售出库：lines 为一行时即单行接口；batch = true 时空行跳过、错误按行汇总 */
  salesOutbound(contractId: number, input: StockExecInput, opts: { batch?: boolean } = {}) {
    const contract = this.requireContract('SALES', contractId, '出库');
    const { ledger, wh } = this.deps.warehouse();
    const usedQty = new Map<string, number>();
    const plans = this.planAll('SALES', input, Boolean(opts.batch), (l, ctx) => this.planOutbound(contractId, l, { usedSerials: ctx.usedSerials, usedQty }));
    const ledgerLines: LedgerLine[] = [];
    for (const p of plans) {
      if (p.kind === 'QTY') {
        ledgerLines.push({ product_id: p.product.id, quantity: p.qty, from: { warehouse_id: p.from.id, bin_id: p.bin }, to: null, contract_line_id: p.line.id });
        continue;
      }
      // 同一合同明细行可能跨仓、跨库位出库：按位置分组
      const groups = new Map<string, { warehouse_id: number; bin_id: number; sns: string[] }>();
      for (const d of p.devices) {
        const key = `${d.warehouse_id}:${d.bin_id ?? 0}`;
        if (!groups.has(key)) groups.set(key, { warehouse_id: d.warehouse_id, bin_id: d.bin_id ?? 0, sns: [] });
        groups.get(key)!.sns.push(d.serial_number);
      }
      for (const g of groups.values()) {
        ledgerLines.push({ product_id: p.line.product_model_id, serial_numbers: g.sns, from: { warehouse_id: g.warehouse_id, bin_id: g.bin_id }, to: null, out_status: 'SOLD', contract_line_id: p.line.id });
      }
    }
    const allSerials = plans.flatMap((p) => (p.kind === 'SERIAL' ? p.sns : []));
    let posted = { id: 0, doc_no: '' };
    this.db.transaction(() => {
      posted = ledger.postStockDocument({
        prefix: 'SO', business_type: 'SALES_OUT', direction: 'OUT',
        contract_id: contractId, contract_type: 'SALES', company_id: contract.customer_id || null, company_name: contract.sign_company_name || null,
        terminal_customer_id: contract.terminal_customer_id || null, terminal_customer_name: contract.terminal_customer_name || null,
        remarks: String(input.remarks ?? '').trim(),
        lines: ledgerLines,
      });
      if (allSerials.length) {
        // 维保截止日先带入本合同维保截止日（合同没填时保留原值）；安装验收时再按投用日重算
        const updateDevice = this.db.prepare('UPDATE devices SET sales_contract_id = ?, current_company_name = ?, warranty_end_date = COALESCE(?, warranty_end_date) WHERE serial_number = ?');
        const contractWarrantyEnd = contract.warranty_end_date ? String(contract.warranty_end_date).slice(0, 10) : null;
        allSerials.forEach((sn) => updateDevice.run(contractId, contract.sign_company_name || null, contractWarrantyEnd, sn));
        // S6：有终端客户的销售出库，设备进入“待安装”
        if (contract.terminal_customer_id) this.deps.onShipped(allSerials);
      }
      const upd = this.db.prepare('UPDATE sales_contract_lines SET shipped_quantity = COALESCE(shipped_quantity, 0) + ? WHERE id = ?');
      for (const p of plans) {
        // 逐行：先记已出库，再处理预留（本合同预留的记为已出库；出了未预留的库存时释放等量预留）
        upd.run(p.qty, p.line.id);
        if (p.kind === 'SERIAL') wh.consumeReservations(contractId, p.line.id, { serials: p.sns, docNo: posted.doc_no });
        else wh.consumeReservations(contractId, p.line.id, { warehouseId: p.from.id, quantity: p.qty, docNo: posted.doc_no });
      }
    })();
    this.deps.recheck('SALES', contractId);
    return {
      success: true, count: plans.reduce((s, p) => s + p.qty, 0), doc_no: posted.doc_no, doc_id: posted.id,
      lines: plans.map((p) => ({ contract_line_id: p.line.id, product_name: p.product.model_name, quantity: p.qty, serial_numbers: p.kind === 'SERIAL' ? p.sns : [] })),
    };
  }
}
