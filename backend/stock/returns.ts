// --------------------------------------------
// 退货（RMA）的库存部分：收货、检验处理、换货发出都经库存账（S5 postStockDocument）
// - 建单只登记申请，设备保持原状（已售出，在客户处），不写库存
// - 收货：设备经“退货入库”进待检区（检验前不可用），解除销售合同与客户，现场运维撤出（S6）
// - 处理：合格 → 待检区移入目标仓库（可用）；损坏 → 移入不合格区并生成报废单（经报废确认环节，未配置环节时直接报废出库）
// - 换货：换货设备经“换货出库”发出（已售出），关联原销售合同与客户；不计入合同明细已出库数量（与旧逻辑一致）
// - 旧数据：按旧逻辑建单、设备已是“退货待检”的退货单照常收货补登入账；建单时已记过退货入库流水，
//   补登的单据不带客户 / 医院，避免医院持有量重复计算
// 在调用方的短事务内调用；规则判断不写库，写库只在 receive / process / shipReplacement。
// --------------------------------------------
import type Database from 'better-sqlite3';
import { localDate } from '../../shared/domain/workCalendar';
import { FlowError, nowIso } from '../flow/common';
import type { Ledger, PostedDoc, WarehouseRow } from '../warehouse/ledger';
import type { WarehouseService } from '../warehouse/service';

/** 未结束的退货单（待收货、已收货待检） */
export const OPEN_RETURN_STATUSES = ['PENDING', 'RECEIVED'] as const;

/** 能收货的设备状态：已售出；旧数据建单时已改为“退货待检”的 */
const RECEIVABLE_DEVICE_STATUSES = ['SOLD', 'RMA'];

export interface ReturnStockDeps {
  db: Database.Database;
  /** 仓储模块（server.ts 中晚于本模块创建，调用时再取） */
  warehouse(): { ledger: Ledger; wh: WarehouseService };
  /** S6：退回的设备撤出现场运维 */
  onWithdrawn(serials: string[], reason: string): void;
  /** S6：换货设备发往有医院的合同，进入待安装 */
  onShipped(serials: string[]): void;
}

export interface ReturnProcessResult {
  receive: PostedDoc | null;
  move: PostedDoc | null;
  scrap: { id: number; scrap_no: string; status: string } | null;
  replacement: PostedDoc | null;
}

const statusText = (d: any) => d.status_name || d.status_id;

export class ReturnStock {
  constructor(private deps: ReturnStockDeps) {}

  private get db() {
    return this.deps.db;
  }

  private get ledger() {
    return this.deps.warehouse().ledger;
  }

  order(id: number) {
    const rma = this.db.prepare('SELECT * FROM return_orders WHERE id = ?').get(id) as any;
    if (!rma) throw new FlowError(404, '退货单不存在');
    return rma;
  }

  private device(sn: string) {
    return this.db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any;
  }

  /** 建单检查：设备须为已售出，且没有未结束的退货单 */
  checkCreate(device: any) {
    const open = this.db.prepare(`SELECT rma_no FROM return_orders WHERE device_sn = ? AND status IN ('PENDING', 'RECEIVED') ORDER BY id DESC LIMIT 1`).get(device.serial_number) as any;
    if (open) throw new FlowError(409, `该设备已有退货单 ${open.rma_no} 在处理`);
    if (device.status_id === 'RMA') throw new FlowError(409, '该设备已有退货单在处理（退货待检）');
    if (device.status_id !== 'SOLD') throw new FlowError(409, `设备当前为“${statusText(device)}”，只有已售出的设备可以退货`);
  }

  /**
   * 检验合格后放入的仓库：指定时须启用且计入可用；
   * 不指定时取收货时记下的目标仓库，再取设备原仓库，都不可用时取默认总仓。
   */
  targetWarehouse(input: unknown, rma: any, device: any): WarehouseRow {
    if (input != null && input !== '' && Number(input) > 0) {
      const w = this.ledger.requireWarehouse(Number(input), '目标仓库');
      if (w.status !== 'ACTIVE' || !w.counts_available) throw new FlowError(400, `检验合格的设备不能放入${w.name}，请选择总仓或现场备件仓`);
      return w;
    }
    for (const id of [rma?.target_warehouse_id, device?.warehouse_id]) {
      const w = this.ledger.warehouse(id);
      if (w && w.status === 'ACTIVE' && w.counts_available) return w;
    }
    return this.ledger.defaultWarehouse();
  }

  /** 收货前检查（不写库）：退货单待收货，设备为已售出（或旧数据的退货待检） */
  checkReceive(rma: any) {
    if (rma.status === 'RECEIVED') throw new FlowError(409, '退货单已收货，请按检验结果处理');
    if (rma.status === 'COMPLETED') throw new FlowError(409, '退货单已处理完成');
    if (rma.status === 'CANCELLED') throw new FlowError(409, '退货单已取消');
    const d = this.device(rma.device_sn);
    if (!d) throw new FlowError(400, '原设备序列号无效或不存在');
    if (!RECEIVABLE_DEVICE_STATUSES.includes(d.status_id)) throw new FlowError(409, `${d.serial_number} 当前为“${statusText(d)}”，不能退货收货`);
    return { device: d, legacy: d.status_id === 'RMA' };
  }

  /** 收货（调用方事务内）：退货入库进待检区，记下检验合格后放入的仓库 */
  receive(rma: any, target: WarehouseRow, opts: { remarks?: string | null } = {}): PostedDoc {
    const { device: d, legacy } = this.checkReceive(rma);
    const inspect = this.ledger.systemWarehouse('INSPECTION');
    const contract = rma.sales_contract_id ? (this.db.prepare('SELECT id FROM sales_contracts WHERE id = ?').get(rma.sales_contract_id) as any) : null;
    const remarks = [
      `退货单 ${rma.rma_no} 收货，检验合格后放入${target.name}`,
      legacy ? `旧退货单补登入账（建单时已记退货入库流水，客户：${rma.customer_name ?? '—'}）` : '',
      String(opts.remarks ?? '').trim(),
    ].filter(Boolean).join('；');
    const posted = this.ledger.postStockDocument({
      prefix: 'RI', business_type: 'RETURN_IN', direction: 'IN',
      contract_id: contract ? contract.id : null, contract_type: contract ? 'SALES' : null,
      company_id: legacy ? null : rma.customer_id ?? null, company_name: legacy ? null : rma.customer_name ?? null,
      terminal_customer_id: legacy ? null : rma.terminal_customer_id ?? null, terminal_customer_name: legacy ? null : rma.terminal_customer_name ?? null,
      remarks, ref_type: 'RETURN', ref_id: rma.id,
      lines: [{ product_id: d.product_model_id, serial_numbers: [d.serial_number], from: null, to: { warehouse_id: inspect.id, bin_id: 0 } }],
    });
    // 回到公司库存：解除销售合同与客户（原关系保留在退货单、单据与时间线；冲红收货时恢复）
    this.db.prepare('UPDATE devices SET sales_contract_id = NULL, current_company_name = NULL WHERE id = ?').run(d.id);
    this.db.prepare(`
      UPDATE return_orders SET status = 'RECEIVED', inbound_date = ?, receive_doc_id = ?, receive_doc_no = ?, target_warehouse_id = ?,
        received_prev_sales_contract_id = ?, received_prev_company_name = ?
      WHERE id = ?
    `).run(localDate(Date.now()), posted.id, posted.doc_no, target.id, d.sales_contract_id ?? null, d.current_company_name ?? null, rma.id);
    this.deps.onWithdrawn([d.serial_number], `退货 ${rma.rma_no ?? rma.id}`);
    return posted;
  }

  /** 处理前检查（不写库）：未收货的先按收货检查；已收货的设备须仍在库 */
  checkProcess(rma: any) {
    if (rma.status === 'COMPLETED') throw new FlowError(409, '退货单已处理完成，不能重复处理');
    if (rma.status === 'CANCELLED') throw new FlowError(409, '退货单已取消');
    if (rma.status === 'PENDING') return { device: this.checkReceive(rma).device, needsReceive: true };
    const d = this.device(rma.device_sn);
    if (!d) throw new FlowError(400, '原设备序列号无效或不存在');
    if (d.status_id !== 'STOCK') throw new FlowError(409, `${d.serial_number} 当前为“${statusText(d)}”，不在库，不能按检验结果处理`);
    return { device: d, needsReceive: false };
  }

  /**
   * 按检验结果处理原设备（调用方事务内；未收货的先收货）：
   * 合格 → 移入目标仓库；损坏 → 移入不合格区并提交报废单（经报废确认环节）。
   */
  process(rma: any, input: { result: 'OK' | 'DAMAGED'; target: WarehouseRow; note?: string | null }): Omit<ReturnProcessResult, 'replacement'> {
    const receive = rma.status === 'PENDING' ? this.receive(rma, input.target) : null;
    const d = this.device(rma.device_sn);
    const here = { warehouse_id: Number(d.warehouse_id), bin_id: d.bin_id ?? 0 };
    const note = String(input.note ?? '').trim();
    let move: PostedDoc | null = null;
    let scrap: ReturnProcessResult['scrap'] = null;
    if (input.result === 'OK') {
      if (here.warehouse_id !== input.target.id) {
        move = this.ledger.postStockDocument({
          prefix: 'RK', business_type: 'RETURN_PASS', direction: 'MOVE', ref_type: 'RETURN', ref_id: rma.id,
          remarks: [`退货单 ${rma.rma_no} 检验合格，放入${input.target.name}`, note].filter(Boolean).join('；'),
          lines: [{ product_id: d.product_model_id, serial_numbers: [d.serial_number], from: here, to: { warehouse_id: input.target.id, bin_id: 0 } }],
        });
      }
    } else {
      const ng = this.ledger.systemWarehouse('NONCONFORMING');
      if (here.warehouse_id !== ng.id) {
        move = this.ledger.postStockDocument({
          prefix: 'RK', business_type: 'RETURN_FAIL', direction: 'MOVE', ref_type: 'RETURN', ref_id: rma.id,
          remarks: [`退货单 ${rma.rma_no} 检验损坏，移入${ng.name}待报废`, note].filter(Boolean).join('；'),
          lines: [{ product_id: d.product_model_id, serial_numbers: [d.serial_number], from: here, to: { warehouse_id: ng.id, bin_id: 0 } }],
        });
      }
      // 报废经报废确认环节（鉴定、审批…）；未配置确认环节时提交即报废出库
      const s = this.deps.warehouse().wh.createScrap(
        { reason_code: 'DAMAGED', opinion: `退货单 ${rma.rma_no} 检验损坏：${note || rma.reason || '损坏'}`, lines: [{ serial_number: d.serial_number }], submit: true },
        { source: 'RMA', sourceRef: rma.rma_no }
      ) as any;
      scrap = { id: s.id, scrap_no: s.scrap_no, status: s.status };
    }
    this.db.prepare(`UPDATE return_orders SET process_doc_id = ?, process_doc_no = ?, scrap_order_id = ?, target_warehouse_id = CASE WHEN ? = 'OK' THEN ? ELSE target_warehouse_id END WHERE id = ?`)
      .run(move?.id ?? null, move?.doc_no ?? null, scrap?.id ?? null, input.result, input.target.id, rma.id);
    return { receive, move, scrap };
  }

  /**
   * 换货发出（调用方事务内）：像销售出库一样经库存账出库为已售出，关联原销售合同与客户、维保截止日；
   * 合同有医院时进入待安装（S6）。不改合同明细已出库数量（换货不是新增销售）。
   */
  shipReplacement(rmaId: number, replacementSn: string, original: { warranty_end_date?: string | null }): PostedDoc {
    const rma = this.order(rmaId);
    const rep = this.device(replacementSn);
    if (!rep) throw new FlowError(400, '换货设备序列号无效或不存在');
    const contractId = rma.sales_contract_id ?? rma.received_prev_sales_contract_id ?? null;
    const contract = contractId ? (this.db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(contractId) as any) : null;
    const posted = this.ledger.postStockDocument({
      prefix: 'HH', business_type: 'REPLACE_OUT', direction: 'OUT',
      contract_id: contract?.id ?? null, contract_type: contract ? 'SALES' : null,
      company_id: rma.customer_id ?? null, company_name: rma.customer_name ?? null,
      terminal_customer_id: rma.terminal_customer_id ?? null, terminal_customer_name: rma.terminal_customer_name ?? null,
      remarks: `退货单 ${rma.rma_no} 换货发出（替换 ${rma.device_sn}）`, ref_type: 'RETURN', ref_id: rma.id,
      lines: [{ product_id: rep.product_model_id, serial_numbers: [rep.serial_number], from: { warehouse_id: Number(rep.warehouse_id), bin_id: rep.bin_id ?? 0 }, to: null, out_status: 'SOLD' }],
    });
    const warrantyEnd = contract?.warranty_end_date ? String(contract.warranty_end_date).slice(0, 10) : original.warranty_end_date ?? null;
    this.db.prepare('UPDATE devices SET sales_contract_id = ?, current_company_name = ?, warranty_end_date = COALESCE(?, warranty_end_date) WHERE id = ?')
      .run(contract?.id ?? null, contract?.sign_company_name ?? rma.customer_name ?? null, warrantyEnd, rep.id);
    if (contract?.terminal_customer_id) this.deps.onShipped([rep.serial_number]);
    this.db.prepare('UPDATE return_orders SET replacement_doc_id = ?, replacement_doc_no = ? WHERE id = ?').run(posted.id, posted.doc_no, rma.id);
    return posted;
  }

  /** 取消：只限待收货的（货没退回来）；旧数据设备已是“退货待检”的须收货后按检验结果处理 */
  cancel(id: number, reason: string) {
    const rma = this.order(id);
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写取消原因');
    if (rma.status !== 'PENDING') throw new FlowError(409, rma.status === 'CANCELLED' ? '退货单已取消' : '退货单已收货或已处理，不能取消');
    const d = this.device(rma.device_sn);
    if (d?.status_id === 'RMA') throw new FlowError(409, '旧退货单的设备已标记为“退货待检”，请收货后按检验结果处理');
    this.db.prepare(`UPDATE return_orders SET status = 'CANCELLED', cancel_reason = ?, cancelled_at = ? WHERE id = ?`).run(String(reason).trim(), nowIso(), id);
    return this.order(id);
  }

  /**
   * 收货单冲红后（通用冲红，同一事务内）：设备已按库存账回到收货前（已售出 / 旧数据的退货待检），
   * 退货单回到待收货，恢复收货时解除的销售合同与客户。现场运维的“已撤出”不自动恢复。
   */
  afterReceiveReversed(rmaId: number, serials: string[]) {
    const rma = this.db.prepare('SELECT * FROM return_orders WHERE id = ?').get(rmaId) as any;
    if (!rma || rma.status !== 'RECEIVED' || !serials.includes(rma.device_sn)) return;
    this.db.prepare('UPDATE devices SET sales_contract_id = COALESCE(sales_contract_id, ?), current_company_name = COALESCE(current_company_name, ?) WHERE serial_number = ?')
      .run(rma.received_prev_sales_contract_id ?? null, rma.received_prev_company_name ?? null, rma.device_sn);
    this.db.prepare(`
      UPDATE return_orders SET status = 'PENDING', inbound_date = NULL, receive_doc_id = NULL, receive_doc_no = NULL, target_warehouse_id = NULL,
        received_prev_sales_contract_id = NULL, received_prev_company_name = NULL
      WHERE id = ?
    `).run(rmaId);
  }
}
