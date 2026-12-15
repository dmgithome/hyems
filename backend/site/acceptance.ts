// --------------------------------------------
// 安装验收（S6 需求 4）：测试项 → 进入试运行 → 院方确认 → 设备在用、维保、计划、S2 / S3 联动；
// 遗留项进异常跟踪；不通过整改后新一轮；运维负责人可撤销（设备尚无巡查与维修时）
// --------------------------------------------
import { deviceWarrantyEnd, profileGaps, validateConclusion, validateTrial, type AcceptanceTest, type OpenItem } from '../../shared/domain/siteOps';
import { localDate } from '../../shared/domain/workCalendar';
import { FlowError } from '../flow/common';
import { allocateCode, registerCode } from '../codeGen';
import { applyContractWarrantyOnAcceptance } from '../warranty';
import { parseJson, SiteCore } from './core';
import type { SiteConfirmResult, SiteConfirmService } from './confirm';
import type { IssueService } from './maintenance';
import type { ProfileService } from './profiles';

const STATUS_LABELS: Record<string, string> = {
  INSTALLING: '安装测试中', TRIAL: '试运行', PENDING_CONFIRM: '待院方确认', ACCEPTED: '已通过', CONDITIONAL: '有条件通过', FAILED: '不通过',
  // 撤销期初导入时作废的期初验收单（WP3）
  VOID: '已作废',
};

export class AcceptanceService extends SiteCore {
  confirm!: SiteConfirmService;
  profiles!: ProfileService;
  issues!: IssueService;
  /** 事务提交后重新判断 S2 自动环节 */
  pendingRecheck = new Set<number>();

  private log(id: number, action: string, comment?: string | null) {
    this.db.prepare('INSERT INTO acceptance_logs (acceptance_id, action, operator_id, operator, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, action, this.actor().id, this.actor().name, comment ?? null, this.now());
  }

  private get(id: number) {
    const a = this.db.prepare('SELECT * FROM acceptances WHERE id = ?').get(id) as any;
    if (!a) throw new FlowError(404, '验收单不存在');
    return a;
  }

  view(id: number) {
    const a = this.get(id);
    const devices = (this.db.prepare(`
      SELECT ad.*, d.serial_number, d.model_name, d.operation_status, d.commissioned_at, d.warranty_end_date FROM acceptance_devices ad JOIN devices d ON d.id = ad.device_id WHERE ad.acceptance_id = ? ORDER BY d.serial_number
    `).all(id) as any[]).map((d) => ({ ...d, location: this.locationText(d.site_location_id) }));
    const contract = this.db.prepare('SELECT id, contract_no, project_name FROM sales_contracts WHERE id = ?').get(a.sales_contract_id) as any;
    return {
      ...a, status_label: STATUS_LABELS[a.status] ?? a.status,
      tests: parseJson<AcceptanceTest[]>(a.tests_json, []), open_items: parseJson<OpenItem[]>(a.open_items_json, []),
      contract, terminal_customer_name: this.terminalName(a.terminal_customer_id), lead_engineer_name: this.userName(a.lead_engineer_id),
      devices, confirmations: this.confirm.list('ACCEPTANCE', id),
      logs: this.db.prepare('SELECT * FROM acceptance_logs WHERE acceptance_id = ? ORDER BY id').all(id),
      issues: this.db.prepare(`SELECT id, issue_no, description, status, due_date FROM site_issues WHERE source = 'ACCEPTANCE' AND source_ref = ? ORDER BY id`).all(a.acceptance_no),
    };
  }

  list(filter: { sales_contract_id?: number | null; terminal_customer_id?: number | null; status?: string | null; mine?: boolean }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.sales_contract_id) { where.push('sales_contract_id = ?'); params.push(filter.sales_contract_id); }
    if (filter.terminal_customer_id) { where.push('terminal_customer_id = ?'); params.push(filter.terminal_customer_id); }
    if (filter.status) { where.push('status = ?'); params.push(filter.status); }
    if (filter.mine) { where.push('lead_engineer_id = ?'); params.push(this.me().id); }
    return (this.db.prepare(`SELECT id FROM acceptances ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 300`).all(...params) as any[]).map((r) => {
      const v = this.view(r.id);
      return { ...v, logs: undefined, device_count: v.devices.length };
    });
  }

  /** 有待验收设备的销售合同（已审核、有终端客户；工程师不一定有合同查看权限，这里只给编号、项目、医院与台数） */
  contracts(filter: { terminal_customer_id?: number | null }) {
    return (this.db.prepare(`
      SELECT c.id, c.contract_no, c.project_name, c.terminal_customer_id, COUNT(d.id) AS pending_devices FROM sales_contracts c
      JOIN devices d ON d.sales_contract_id = c.id AND d.status_id = 'SOLD' AND COALESCE(d.operation_status, 'PENDING_INSTALL') IN ('PENDING_INSTALL', 'TRIAL')
        AND NOT EXISTS (SELECT 1 FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = d.id AND a.status NOT IN ('FAILED', 'VOID'))
      WHERE COALESCE(c.audit_status, 'DRAFT') = 'APPROVED' AND c.terminal_customer_id IS NOT NULL ${filter.terminal_customer_id ? 'AND c.terminal_customer_id = ?' : ''}
      GROUP BY c.id ORDER BY c.id DESC LIMIT 300
    `).all(...(filter.terminal_customer_id ? [filter.terminal_customer_id] : [])) as any[]).map((c) => ({ ...c, terminal_customer_name: this.terminalName(c.terminal_customer_id) }));
  }

  /** 验收测试项模板（HW-IMP-01 §8，可增删改；已建的验收单按建单时的副本） */
  testTemplate(): AcceptanceTest[] {
    return parseJson<AcceptanceTest[]>((this.db.prepare(`SELECT value FROM system_settings WHERE key = 'acceptance_tests'`).get() as any)?.value, []);
  }

  saveTestTemplate(tests: AcceptanceTest[]) {
    if (!Array.isArray(tests) || tests.length === 0) throw new FlowError(400, '请至少设置一项验收测试');
    const normalized = this.db.transaction(() => {
      const codes = new Set<string>();
      const out: Array<{ code: string; name: string; content: string }> = [];
      for (const t of tests) {
        const name = String(t?.name ?? '').trim();
        if (!name) throw new FlowError(400, '每项须有测试项名称');
        const rawCode = String(t?.code ?? '').trim();
        const code = rawCode || allocateCode(this.db, 'ACCEPTANCE_TEST');
        if (rawCode) registerCode(this.db, code, 'ACCEPTANCE_TEST');
        if (codes.has(code)) throw new FlowError(400, `编码 ${code} 重复`);
        codes.add(code);
        out.push({ code, name, content: String(t?.content ?? '') });
      }
      this.db.prepare(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ('acceptance_tests', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
        .run(JSON.stringify(out), this.actor().id, this.now());
      return out;
    })();
    void normalized;
    return this.testTemplate();
  }

  /** 合同下可验收的设备：已出库、待安装或试运行、未在进行中的验收单里 */
  candidates(contractId: number) {
    return (this.db.prepare(`
      SELECT d.id, d.serial_number, d.model_name, d.operation_status, d.site_location_id FROM devices d
      WHERE d.sales_contract_id = ? AND d.status_id = 'SOLD' AND COALESCE(d.operation_status, 'PENDING_INSTALL') IN ('PENDING_INSTALL', 'TRIAL')
        AND NOT EXISTS (SELECT 1 FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = d.id AND a.status NOT IN ('FAILED', 'VOID'))
      ORDER BY d.serial_number
    `).all(contractId) as any[]).map((d) => ({ ...d, location: this.locationText(d.site_location_id) }));
  }

  private checkDevices(contract: any, devices: Array<{ device_id: number; site_location_id: number }>, selfId: number | null) {
    if (!Array.isArray(devices) || devices.length === 0) throw new FlowError(400, '请选择本次验收的设备');
    for (const x of devices) {
      const d = this.device(Number(x.device_id));
      if (d.sales_contract_id !== contract.id || d.status_id !== 'SOLD') throw new FlowError(400, `${d.serial_number} 不是本合同已出库的设备`);
      if (!['PENDING_INSTALL', 'TRIAL', null].includes(d.operation_status ?? null)) throw new FlowError(409, `${d.serial_number} 已验收或已撤出`);
      const busy = this.db.prepare(`SELECT a.acceptance_no FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = ? AND a.status NOT IN ('FAILED', 'VOID') AND a.id IS NOT ?`).get(d.id, selfId) as any;
      if (busy) throw new FlowError(409, `${d.serial_number} 已在验收单 ${busy.acceptance_no} 中`);
      const loc = this.db.prepare(`SELECT * FROM site_locations WHERE id = ? AND status = 'ACTIVE'`).get(Number(x.site_location_id)) as any;
      if (!loc || loc.terminal_customer_id !== contract.terminal_customer_id) throw new FlowError(400, `${d.serial_number} 请选择本医院的安装位置`);
    }
  }

  create(input: { sales_contract_id?: number; lead_engineer_id?: number; devices?: Array<{ device_id: number; site_location_id: number }>; training_id?: number }) {
    const contract = this.db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(Number(input.sales_contract_id)) as any;
    if (!contract) throw new FlowError(404, '销售合同不存在');
    if ((contract.audit_status || 'DRAFT') !== 'APPROVED') throw new FlowError(409, '销售合同审核通过后才能验收');
    if (!contract.terminal_customer_id) throw new FlowError(400, '销售合同没有终端客户');
    const gaps = profileGaps(this.profile(contract.terminal_customer_id));
    if (gaps.length) throw new FlowError(409, `请先在运维档案中填写院内责任人和默认工程师（缺：${gaps.join('、')}）`);
    this.checkDevices(contract, input.devices ?? [], null);
    const lead = Number(input.lead_engineer_id || this.me().id);
    if (!this.db.prepare(`SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'`).get(lead) && lead !== 0) throw new FlowError(400, '实施负责人需为在职用户');
    const tests = this.testTemplate().map((t) => ({ ...t, result: null, note: null }));
    const id = this.tx(() => {
      const no = this.dailyNo('acceptances', 'acceptance_no', 'YS');
      const newId = Number(this.db.prepare(`INSERT INTO acceptances (acceptance_no, sales_contract_id, terminal_customer_id, lead_engineer_id, tests_json, training_id, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'INSTALLING', ?, ?)`)
        .run(no, contract.id, contract.terminal_customer_id, lead, JSON.stringify(tests), input.training_id ?? null, this.actor().id, this.now()).lastInsertRowid);
      const ins = this.db.prepare('INSERT INTO acceptance_devices (acceptance_id, device_id, site_location_id) VALUES (?, ?, ?)');
      for (const x of input.devices!) ins.run(newId, Number(x.device_id), Number(x.site_location_id));
      this.log(newId, 'CREATE', `${input.devices!.length} 台设备`);
      return newId;
    });
    return this.view(id);
  }

  private assertLead(a: any) {
    if (a.lead_engineer_id !== this.me().id && !this.isOpsLead()) throw new FlowError(403, '只有实施负责人或运维负责人可以操作');
  }

  update(id: number, input: { tests?: AcceptanceTest[]; devices?: Array<{ device_id: number; site_location_id: number; result?: string }>; training_id?: number | null; hospital_acceptor?: string }) {
    const a = this.get(id);
    this.assertLead(a);
    if (!['INSTALLING', 'TRIAL', 'FAILED'].includes(a.status)) throw new FlowError(409, '验收单已提交院方确认或已完成');
    const contract = this.db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(a.sales_contract_id) as any;
    this.tx(() => {
      if (input.tests) {
        const current = parseJson<AcceptanceTest[]>(a.tests_json, []);
        const merged = input.tests.map((t) => {
          if (t.result && !['PASS', 'FAIL', 'NA'].includes(t.result)) throw new FlowError(400, '测试结果只能是通过、不通过、不适用');
          if (!t.name || !String(t.name).trim()) throw new FlowError(400, '测试项名称不能为空');
          return { ...(current.find((c) => c.code === t.code) ?? {}), ...t };
        });
        this.db.prepare('UPDATE acceptances SET tests_json = ? WHERE id = ?').run(JSON.stringify(merged), id);
      }
      if (input.devices) {
        if (a.status === 'TRIAL') throw new FlowError(409, '试运行中不能更换设备');
        this.checkDevices(contract, input.devices, id);
        this.db.prepare('DELETE FROM acceptance_devices WHERE acceptance_id = ?').run(id);
        const ins = this.db.prepare('INSERT INTO acceptance_devices (acceptance_id, device_id, site_location_id, result) VALUES (?, ?, ?, ?)');
        for (const x of input.devices) ins.run(id, Number(x.device_id), Number(x.site_location_id), x.result === 'FAIL' ? 'FAIL' : 'PASS');
      }
      if (input.training_id !== undefined) this.db.prepare('UPDATE acceptances SET training_id = ? WHERE id = ?').run(input.training_id, id);
      if (input.hospital_acceptor !== undefined) this.db.prepare('UPDATE acceptances SET hospital_acceptor = ? WHERE id = ?').run(input.hospital_acceptor, id);
      this.log(id, 'UPDATE');
    });
    return this.view(id);
  }

  /** 测试全部通过 → 进入试运行；不通过整改后重新提交为新一轮 */
  trial(id: number) {
    const a = this.get(id);
    this.assertLead(a);
    if (!['INSTALLING', 'FAILED'].includes(a.status)) throw new FlowError(409, '验收单已在试运行或已提交');
    const v = validateTrial(parseJson<AcceptanceTest[]>(a.tests_json, []));
    if (v.length) throw new FlowError(400, v[0].message, v);
    const devices = this.db.prepare('SELECT * FROM acceptance_devices WHERE acceptance_id = ?').all(id) as any[];
    this.tx(() => {
      for (const x of devices) {
        this.profiles.applyOperation(x.device_id, 'TRIAL', { trial_started_at: this.now(), site_location_id: x.site_location_id, location: this.locationText(x.site_location_id) });
      }
      this.db.prepare(`UPDATE acceptances SET status = 'TRIAL', trial_at = ?, round_no = round_no + CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END WHERE id = ?`).run(this.now(), id);
      this.log(id, 'TRIAL', a.status === 'FAILED' ? `整改后重新验收（第 ${a.round_no + 1} 轮）` : null);
    });
    return this.view(id);
  }

  /** 给出验收结论并发起院方确认；不通过直接记为不通过 */
  requestConfirm(id: number, input: { conclusion?: string; open_items?: OpenItem[]; hospital_acceptor?: string; mode?: string; signer_name?: string; signature_attachment_id?: number; phone?: string }) {
    const a = this.get(id);
    this.assertLead(a);
    if (!['TRIAL', 'PENDING_CONFIRM'].includes(a.status)) throw new FlowError(409, '验收单须先进入试运行');
    const v = validateConclusion(input.conclusion, input.open_items);
    if (v.length) throw new FlowError(400, v[0].message, v);
    if (input.conclusion === 'FAIL') {
      this.tx(() => {
        this.db.prepare(`UPDATE acceptances SET status = 'FAILED', conclusion = 'FAIL', hospital_acceptor = COALESCE(?, hospital_acceptor) WHERE id = ?`).run(input.hospital_acceptor ?? null, id);
        this.log(id, 'FAIL', '验收不通过，整改后重新提交');
      });
      return this.view(id);
    }
    this.tx(() => {
      this.db.prepare(`UPDATE acceptances SET status = 'PENDING_CONFIRM', conclusion = ?, open_items_json = ?, hospital_acceptor = COALESCE(?, hospital_acceptor) WHERE id = ?`)
        .run(input.conclusion, JSON.stringify(input.open_items ?? []), input.hospital_acceptor ?? null, id);
      this.log(id, 'REQUEST_CONFIRM', input.conclusion === 'CONDITIONAL' ? `有条件通过，遗留 ${input.open_items?.length ?? 0} 项` : '通过');
      this.confirm.request({ biz_type: 'ACCEPTANCE', biz_id: id, mode: input.mode, signer_name: input.signer_name ?? input.hospital_acceptor, signature_attachment_id: input.signature_attachment_id, phone: input.phone });
    });
    return this.view(id);
  }

  /** 院方确认回调：设备在用、投用日期、维保截止、遗留项、S2 / S3 */
  confirmed(id: number, result: SiteConfirmResult) {
    const a = this.get(id);
    if (a.status !== 'PENDING_CONFIRM') return;
    const contract = this.db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(a.sales_contract_id) as any;
    const today = this.today();
    const devices = this.db.prepare('SELECT * FROM acceptance_devices WHERE acceptance_id = ?').all(id) as any[];
    // 合同维保期按验收合格日起算并回填合同起止日期
    applyContractWarrantyOnAcceptance(this.db, 'SALES', a.sales_contract_id, today);
    for (const x of devices) {
      const warranty = deviceWarrantyEnd(today, contract);
      this.profiles.applyOperation(x.device_id, 'ACCEPTED', { commissioned_at: today, site_location_id: x.site_location_id, ...(warranty ? { warranty_end_date: warranty } : {}) });
    }
    for (const it of parseJson<OpenItem[]>(a.open_items_json, [])) {
      this.issues.createIssue({ source: 'ACCEPTANCE', source_ref: a.acceptance_no, device_id: devices.length === 1 ? devices[0].device_id : null, terminal_customer_id: a.terminal_customer_id, severity: 'MEDIUM', description: `验收遗留：${it.content}`, owner_id: it.owner_id, due_date: it.due_date }, { inTx: true });
    }
    this.db.prepare(`UPDATE acceptances SET status = ?, accepted_at = ? WHERE id = ?`).run(a.conclusion === 'CONDITIONAL' ? 'CONDITIONAL' : 'ACCEPTED', this.now(), id);
    this.log(id, 'ACCEPTED', result === 'UNCONFIRMED_CLOSED' ? '院方未确认关闭' : '院方已确认');
    this.emit('ACCEPTANCE_DONE', { bizType: 'SALES_CONTRACT', bizId: a.sales_contract_id, receivers: [contract.owner_id ?? contract.created_by_id ?? 0, a.lead_engineer_id], payload: { contract_type: 'SALES', contract_id: a.sales_contract_id, contract_no: contract.contract_no, acceptance_no: a.acceptance_no, devices: devices.length } });
    this.pendingRecheck.add(a.sales_contract_id);
  }

  /** 撤销验收（录错）：仅运维负责人；设备尚无巡查与维修记录；设备回到试运行，S2 环节重新打开 */
  revoke(id: number, reason: string) {
    if (!this.isOpsLead()) throw new FlowError(403, '只有运维负责人可以撤销验收');
    if (!reason || !String(reason).trim()) throw new FlowError(400, '请填写撤销原因');
    const a = this.get(id);
    if (!['ACCEPTED', 'CONDITIONAL'].includes(a.status)) throw new FlowError(409, '只有已通过的验收可以撤销');
    const devices = this.db.prepare('SELECT ad.device_id, d.serial_number FROM acceptance_devices ad JOIN devices d ON d.id = ad.device_id WHERE ad.acceptance_id = ?').all(id) as any[];
    for (const x of devices) {
      const used = this.db.prepare(`SELECT 1 FROM inspection_records WHERE device_id = ? AND status NOT IN ('VOID', 'DRAFT') LIMIT 1`).get(x.device_id)
        || this.db.prepare(`SELECT 1 FROM repair_tickets WHERE device_sn = ? AND COALESCE(reported_at, created_at) >= ? LIMIT 1`).get(x.serial_number, a.accepted_at);
      if (used) throw new FlowError(409, `设备 ${x.serial_number} 已有巡查 / 维修记录，不能撤销验收`);
    }
    this.tx(() => {
      for (const x of devices) {
        this.profiles.applyOperation(x.device_id, 'ACCEPT_REVOKED', { commissioned_at: null });
        this.db.prepare(`UPDATE maintenance_plans SET status = 'CANCELLED', cancel_reason = '撤销验收' WHERE device_id = ? AND status IN ('PENDING', 'OVERDUE')`).run(x.device_id);
      }
      this.db.prepare(`UPDATE site_issues SET status = 'CANCELLED', closed_at = ? WHERE source = 'ACCEPTANCE' AND source_ref = ? AND status = 'OPEN'`).run(this.now(), a.acceptance_no);
      this.db.prepare(`UPDATE acceptances SET status = 'TRIAL', revoked_at = ?, revoke_reason = ?, accepted_at = NULL, conclusion = NULL WHERE id = ?`).run(this.now(), String(reason).trim(), id);
      this.log(id, 'REVOKE', reason);
    });
    this.pendingRecheck.add(a.sales_contract_id);
    return this.view(id);
  }

  /** S2 自动条件“安装验收完成”：合同已出库设备全部有通过 / 有条件通过的验收 */
  acceptanceDone(contractId: number): boolean {
    const shipped = this.db.prepare(`SELECT id FROM devices WHERE sales_contract_id = ? AND status_id NOT IN ('REVERSED')`).all(contractId) as any[];
    if (shipped.length === 0) return false;
    return shipped.every((d) => this.db.prepare(`SELECT 1 FROM acceptance_devices ad JOIN acceptances a ON a.id = ad.acceptance_id WHERE ad.device_id = ? AND a.status IN ('ACCEPTED', 'CONDITIONAL')`).get(d.id));
  }

  /** S3 款项触发“验收”：最后一台设备的验收日期 */
  acceptanceDate(contractId: number): string | null {
    if (!this.acceptanceDone(contractId)) return null;
    const r = this.db.prepare(`SELECT MAX(a.accepted_at) AS t FROM acceptances a WHERE a.sales_contract_id = ? AND a.status IN ('ACCEPTED', 'CONDITIONAL')`).get(contractId) as any;
    // accepted_at 为 UTC 时间戳，按业务日历换成本地日期
    return r?.t ? localDate(Date.parse(r.t), this.deps.calendar()) : null;
  }

  summary(id: number) {
    const a = this.view(id);
    return {
      title: `安装验收 ${a.acceptance_no}`,
      device: a.devices.map((d: any) => `${d.model_name} ${d.serial_number}`).join('、'),
      date: this.today(),
      lines: [
        `结论：${a.conclusion === 'CONDITIONAL' ? '有条件通过' : '通过'}`,
        ...a.tests.map((t: AcceptanceTest) => `${t.name}：${t.result === 'PASS' ? '通过' : t.result === 'NA' ? '不适用' : '不通过'}`),
        ...a.open_items.map((i: OpenItem) => `遗留：${i.content}（${i.due_date}）`),
      ],
      terminal_customer_id: a.terminal_customer_id,
      engineer_id: a.lead_engineer_id,
    };
  }

  assertCanConfirm(id: number) {
    const a = this.get(id);
    if (a.status !== 'PENDING_CONFIRM') throw new FlowError(409, '验收单不在待院方确认状态');
    this.assertLead(a);
  }
}
