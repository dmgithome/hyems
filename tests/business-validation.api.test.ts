import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { addLineAndApprove, approveContractViaFlow, useSingleApprovalFlow } from './helpers/flow';

type BackendModule = typeof import('../backend/server');

let backend: BackendModule;
let baseUrl = '';
let dbPath = '';

async function apiFetch<T>(apiPath: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const msg = typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`;
    throw new Error(`${init?.method || 'GET'} ${apiPath} failed: ${msg}`);
  }
  return data as T;
}

async function apiFetchError(apiPath: string, init?: RequestInit): Promise<{ status: number; error: string }> {
  const res = await fetch(`${baseUrl}${apiPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }

  return {
    status: res.status,
    error: typeof data?.error === 'string' ? data.error : String(data || ''),
  };
}

describe('Business validation API (E2E)', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-business-validation-${randomUUID()}.db`);
    process.env.EMS_DB_PATH = dbPath;
    process.env.EMS_NO_LISTEN = '1';

    backend = (await import('../backend/server')) as BackendModule;
    const server = backend.startServer(0);
    await new Promise<void>((resolve) => server.on('listening', resolve));
    const port = (server.address() as any)?.port as number;
    baseUrl = `http://localhost:${port}/api`;
  });

  afterAll(() => {
    try {
      backend.stopServer();
      backend.closeDb();
    } finally {
      try { fs.unlinkSync(dbPath); } catch {}
      try { fs.unlinkSync(`${dbPath}-wal`); } catch {}
      try { fs.unlinkSync(`${dbPath}-shm`); } catch {}
    }
  });

  it('rejects sales contracts whose warranty end date is earlier than start date', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '客户-日期校验',
        type_code: 'CUSTOMER',
      }),
    });

    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: '终端客户-日期校验',
      }),
    });

    const result = await apiFetchError('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-VAL-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '日期校验项目',
        total_amount: 1000,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-04-01',
        warranty_end_date: '2026-03-31',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('维保结束日期不能早于维保开始日期');
  });

  it('rejects purchase contracts whose supplier is not a supplier company', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-错误供应商-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });

    const result = await apiFetchError('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-BAD-${randomUUID().slice(0, 8)}`,
        supplier_id: customer.id,
        total_amount: 1000,
        created_at: '2026-03-30',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('supplier_id 必须指向供应商类型合作伙伴');
  });

  it('creates purchase contracts with lines and derives total amount from goods plus adjustment', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-创建带明细-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `PO-LINE-CREATE-${randomUUID().slice(0, 8)}`,
        model_name: '采购建单明细型号',
        standard_price: 100,
      }),
    });

    const created = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-CREATE-LINE-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 1,
        adjustment_amount: 20,
        created_at: '2026-03-30',
        lines: [
          {
            product_model_id: product.id,
            quantity: 2,
            unit_price: 100,
          },
        ],
      }),
    });

    const contracts = await apiFetch<any[]>('/purchase-contracts');
    const contract = contracts.find((item) => item.id === created.id);

    expect(contract).toBeTruthy();
    expect(contract.total_amount).toBe(220);
    expect(contract.goods_amount).toBe(200);
    expect(contract.adjustment_amount).toBe(20);
    expect(contract.planned_quantity).toBe(2);
  });

  it('creates sales contracts with lines and derives total amount from goods plus adjustment', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-创建带明细-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-创建带明细-${randomUUID().slice(0, 6)}`,
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `SO-LINE-CREATE-${randomUUID().slice(0, 8)}`,
        model_name: '销售建单明细型号',
        standard_price: 150,
      }),
    });

    const created = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-CREATE-LINE-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '销售建单带明细',
        total_amount: 1,
        adjustment_amount: 30,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2027-03-30',
        lines: [
          {
            product_model_id: product.id,
            quantity: 2,
            unit_price: 150,
          },
        ],
      }),
    });

    const contracts = await apiFetch<any[]>('/sales-contracts');
    const contract = contracts.find((item) => item.id === created.id);

    expect(contract).toBeTruthy();
    expect(contract.total_amount).toBe(330);
    expect(contract.goods_amount).toBe(300);
    expect(contract.adjustment_amount).toBe(30);
    expect(contract.planned_quantity).toBe(2);
  });

  it('rejects receipt amounts that exceed the remaining receivable amount', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-收款上限-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-收款上限-${randomUUID().slice(0, 6)}`,
      }),
    });

    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-REC-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '收款上限校验项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });

    await addLineAndApprove(apiFetch, 'sales', sales.id, 100);
    const result = await apiFetchError(`/sales-contracts/${sales.id}/receipts`, {
      method: 'POST',
      body: JSON.stringify({
        amount: 101,
        receipt_date: '2026-03-30',
        receipt_method: '银行转账',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('收款金额不能超过合同剩余未收金额');
  });

  it('rejects invoice amounts that exceed the remaining uninvoiced amount', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-开票上限-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-开票上限-${randomUUID().slice(0, 6)}`,
      }),
    });

    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-INV-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '开票上限校验项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });

    await addLineAndApprove(apiFetch, 'sales', sales.id, 100);
    const result = await apiFetchError(`/contracts/${sales.id}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        contract_type: 'SALES',
        invoice_no: `INV-LIMIT-${randomUUID().slice(0, 8)}`,
        amount: 101,
        invoice_date: '2026-03-30',
        invoice_type: '增值税专用发票',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('发票金额不能超过合同剩余未开票金额');
  });

  it('rejects negative actual deduction when processing refund returns', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '供应商-退货校验',
        type_code: 'SUPPLIER',
      }),
    });
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '客户-退货校验',
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: '终端客户-退货校验',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `RET-${randomUUID().slice(0, 8)}`,
        model_name: '退货校验型号',
        standard_price: 100,
      }),
    });

    const today = '2026-03-30';
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-RET-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 100,
        created_at: today,
      }),
    });
    const purchaseLine = await apiFetch<{ id: number }>('/purchase-contracts/1/lines'.replace('/1/', `/${purchase.id}/`), {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });
    const sn = `SN-RET-${randomUUID().slice(0, 6)}`;
    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);
    await apiFetch(`/purchase-contracts/${purchase.id}/inbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: purchaseLine.id,
        warehouse: '主仓库-A区',
        serial_numbers: [sn],
      }),
    });

    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-RET-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '退货校验项目',
        total_amount: 100,
        signed_date: today,
        warranty_start_date: today,
        warranty_end_date: today,
      }),
    });
    const salesLine = await apiFetch<{ id: number }>(`/sales-contracts/${sales.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });
    await approveContractViaFlow(apiFetch, 'sales', sales.id);
    await apiFetch(`/sales-contracts/${sales.id}/outbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: salesLine.id,
        serial_numbers: [sn],
      }),
    });

    const createdReturn = await apiFetch<{ id: number }>('/returns', {
      method: 'POST',
      body: JSON.stringify({
        rma_no: `TH-${randomUUID().slice(0, 8)}`,
        customerId: customer.id,
        terminalCustomerId: terminal.id,
        deviceSn: sn,
        type: 'REFUND',
        reason: '测试负数抵扣',
        sales_contract_id: sales.id,
        contract_line_id: salesLine.id,
        return_quantity: 1,
      }),
    });

    const result = await apiFetchError(`/returns/${createdReturn.id}/process`, {
      method: 'PUT',
      body: JSON.stringify({
        result: 'OK',
        actual_deduction: -1,
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('实际抵扣金额不能为负数');
  });

  it('rejects replacement returns that do not provide a replacement device sn', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-换货校验-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-换货校验-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-换货校验-${randomUUID().slice(0, 6)}`,
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `REP-${randomUUID().slice(0, 8)}`,
        model_name: '换货校验型号',
        standard_price: 100,
      }),
    });

    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-REP-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 100,
        created_at: '2026-03-30',
      }),
    });
    const purchaseLine = await apiFetch<{ id: number }>(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });
    const sn = `SN-REP-${randomUUID().slice(0, 6)}`;
    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);
    await apiFetch(`/purchase-contracts/${purchase.id}/inbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: purchaseLine.id,
        warehouse: '主仓库-A区',
        serial_numbers: [sn],
      }),
    });

    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-REP-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '换货校验项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });
    const salesLine = await apiFetch<{ id: number }>(`/sales-contracts/${sales.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });
    await approveContractViaFlow(apiFetch, 'sales', sales.id);
    await apiFetch(`/sales-contracts/${sales.id}/outbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: salesLine.id,
        serial_numbers: [sn],
      }),
    });

    const createdReturn = await apiFetch<{ id: number }>('/returns', {
      method: 'POST',
      body: JSON.stringify({
        rma_no: `TH-REP-${randomUUID().slice(0, 8)}`,
        customerId: customer.id,
        terminalCustomerId: terminal.id,
        deviceSn: sn,
        type: 'REPLACEMENT',
        reason: '测试缺少换货设备',
        sales_contract_id: sales.id,
        contract_line_id: salesLine.id,
        return_quantity: 1,
      }),
    });

    const result = await apiFetchError(`/returns/${createdReturn.id}/process`, {
      method: 'PUT',
      body: JSON.stringify({
        result: 'OK',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('换货类型必须提供换货设备序列号');
  });

  it('rejects deposit records whose amount differs from the contract deposit amount', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-押金校验-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-押金校验-${randomUUID().slice(0, 6)}`,
      }),
    });

    const loanContract = await apiFetch<{ id: number }>('/loan-contracts', {
      method: 'POST',
      body: JSON.stringify({
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        start_date: '2026-03-30',
        end_date: '2026-04-30',
        deposit_amount: 1000,
      }),
    });

    const result = await apiFetchError(`/loan-contracts/${loanContract.id}/deposit`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'RECEIVE',
        amount: 999,
        payment_method: '银行转账',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('押金金额必须等于合同约定押金金额');
  });

  it('rejects one-time purchases whose quantity is not greater than zero', async () => {
    const result = await apiFetchError('/onetime', {
      method: 'POST',
      body: JSON.stringify({
        record_no: `OTP-${randomUUID().slice(0, 8)}`,
        project_name: '一次性采购校验项目',
        item_name: '耗材',
        consignee: '张三',
        address: '测试地址',
        expected_date: '2026-03-30',
        quantity: 0,
        unit_price: 10,
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('数量必须大于0');
  });

  it('rejects products whose model_code is missing', async () => {
    const result = await apiFetchError('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_name: '缺少型号编码',
        standard_price: 10,
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('型号编码必填');
  });

  it('rejects BOM lines that reference non-PART materials', async () => {
    const finished = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `FIN-${randomUUID().slice(0, 8)}`,
        model_name: '成品物料',
        material_attribute: 'FINISHED',
        standard_price: 100,
      }),
    });

    const result = await apiFetchError('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `BOM-${randomUUID().slice(0, 8)}`,
        model_name: 'BOM 非法引用',
        material_attribute: 'FINISHED',
        standard_price: 200,
        bom: [
          {
            material_id: finished.id,
            quantity: 1,
          },
        ],
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('BOM 子件必须选择物料属性为 PART 的产品');
  });

  it('rejects product updates that reuse another product model_code', async () => {
    const left = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `DUP-A-${randomUUID().slice(0, 6)}`,
        model_name: '产品A',
        standard_price: 10,
      }),
    });

    const right = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `DUP-B-${randomUUID().slice(0, 6)}`,
        model_name: '产品B',
        standard_price: 20,
      }),
    });

    const existingProducts = await apiFetch<Array<{ id: number; model_code: string; model_name: string; standard_price: number }>>('/products');
    const leftProduct = existingProducts.find((item) => item.id === left.id)!;

    const result = await apiFetchError(`/products/${right.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        model_code: leftProduct.model_code,
        model_name: '产品B-更新',
        standard_price: 30,
        material_attribute: 'FINISHED',
        bom: [],
      }),
    });

    expect(result.status).toBe(409);
    expect(result.error).toBe('型号编码已存在，请更换');
  });

  it('rejects enum items whose id duplicates within the same enum type', async () => {
    const enumCode = `ENUM_${randomUUID().slice(0, 8).toUpperCase()}`;

    await apiFetch('/enums', {
      method: 'POST',
      body: JSON.stringify({
        code: enumCode,
        name: '测试字典',
      }),
    });

    await apiFetch(`/enums/${enumCode}/items`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'ACTIVE',
        label: '启用',
      }),
    });

    const result = await apiFetchError(`/enums/${enumCode}/items`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'ACTIVE',
        label: '重复启用',
      }),
    });

    expect(result.status).toBe(409);
    expect(result.error).toBe('同一字典下的枚举项编码不能重复');
  });

  it('rejects custom fields whose key duplicates within the same entity', async () => {
    const fieldKey = `profit_${randomUUID().slice(0, 6)}`;

    await apiFetch('/custom-fields', {
      method: 'POST',
      body: JSON.stringify({
        entity_type: 'SALES_CONTRACT',
        key: fieldKey,
        label: '利润字段',
        field_type: 'NUMBER',
        display_locations: ['FORM_CREATE'],
      }),
    });

    const result = await apiFetchError('/custom-fields', {
      method: 'POST',
      body: JSON.stringify({
        entity_type: 'SALES_CONTRACT',
        key: fieldKey,
        label: '利润字段-重复',
        field_type: 'NUMBER',
        display_locations: ['FORM_EDIT'],
      }),
    });

    expect(result.status).toBe(409);
    expect(result.error).toBe('同一实体下字段 Key 不能重复');
  });

  it('rejects formula custom fields that reference unknown fields', async () => {
    const result = await apiFetchError('/custom-fields', {
      method: 'POST',
      body: JSON.stringify({
        entity_type: 'SALES_CONTRACT',
        key: `margin_${randomUUID().slice(0, 6)}`,
        label: '毛利',
        field_type: 'NUMBER',
        display_locations: ['FORM_CREATE'],
        value_source: 'FORMULA',
        formula: 'total_amount - missing_field',
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('计算公式引用了不存在的字段: missing_field');
  });

  it('rejects device updates when the device does not exist', async () => {
    const result = await apiFetchError('/devices/999999', {
      method: 'PUT',
      body: JSON.stringify({
        location: '测试仓位',
      }),
    });

    expect(result.status).toBe(404);
    expect(result.error).toBe('设备不存在');
  });

  it('rejects deleting companies that are still referenced by repair tickets', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-删除校验-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-删除校验-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-删除校验-${randomUUID().slice(0, 6)}`,
      }),
    });
    const part = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `DEL-${randomUUID().slice(0, 8)}`,
        model_name: '删除校验产品',
        material_attribute: 'PART',
        standard_price: 88,
      }),
    });
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-DEL-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 88,
        created_at: '2026-03-30',
      }),
    });
    const purchaseLine = await apiFetch<{ id: number }>(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: part.id,
        quantity: 1,
        unit_price: 88,
      }),
    });
    const sn = `SN-DEL-${randomUUID().slice(0, 6)}`;
    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);
    await apiFetch(`/purchase-contracts/${purchase.id}/inbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: purchaseLine.id,
        warehouse: '删除校验仓库',
        serial_numbers: [sn],
      }),
    });

    await apiFetch('/repairs', {
      method: 'POST',
      body: JSON.stringify({
        ticket_no: `WX-${randomUUID().slice(0, 8)}`,
        deviceSn: sn,
        customerId: customer.id,
        terminalCustomerId: terminal.id,
        issue: '删除校验维修',
        problem_category: 'HARDWARE',
      }),
    });

    const result = await apiFetchError(`/companies/${customer.id}`, {
      method: 'DELETE',
    });

    expect(result.status).toBe(409);
    expect(result.error).toContain('维修工单客户');
  });

  it('rejects purchase contract lines whose goods total exceeds contract total', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-总额明细-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `LINE-LIMIT-${randomUUID().slice(0, 8)}`,
        model_name: '合同明细总额校验型号',
        standard_price: 100,
      }),
    });
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-LINE-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 100,
        created_at: '2026-03-30',
      }),
    });

    await apiFetch(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 60,
      }),
    });

    const result = await apiFetchError(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 50,
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('合同明细货值合计加调整金额不能超过合同总额');
  });

  it('rejects shrinking sales contract total below existing received amount', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-收款压缩-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-收款压缩-${randomUUID().slice(0, 6)}`,
      }),
    });
    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-SHRINK-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '收款压缩校验项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });

    const { product, line } = await addLineAndApprove(apiFetch, 'sales', sales.id, 100);
    await apiFetch(`/sales-contracts/${sales.id}/receipts`, {
      method: 'POST',
      body: JSON.stringify({
        amount: 80,
        receipt_date: '2026-03-30',
        receipt_method: '银行转账',
      }),
    });

    // 已收款的合同已审核，压缩总额只能走变更单；预校验阶段即被拒绝
    const result = await apiFetchError(`/sales-contracts/${sales.id}/change`, {
      method: 'POST',
      body: JSON.stringify({
        reason: '压缩总额',
        lines: [{ id: line.id, product_model_id: product.id, quantity: 1, unit_price: 70 }],
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('合同总额不能小于已收款金额');
  });

  it('rejects approving purchase contracts whose total does not exactly match goods plus adjustment', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-审批不匹配-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `APP-NG-${randomUUID().slice(0, 8)}`,
        model_name: '审批不匹配型号',
        standard_price: 100,
      }),
    });
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-APP-NG-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 100,
        created_at: '2026-03-30',
      }),
    });

    await apiFetch(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 60,
      }),
    });

    await useSingleApprovalFlow(apiFetch, 'PURCHASE');
    const result = await apiFetchError(`/contracts/purchase/${purchase.id}/flow/submit`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('合同总额必须等于明细货值合计加调整金额');
  });

  it('freezes approved sales contracts and their lines from direct modification', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-冻结校验-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-冻结校验-${randomUUID().slice(0, 6)}`,
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `APP-OK-${randomUUID().slice(0, 8)}`,
        model_name: '审批冻结型号',
        standard_price: 100,
      }),
    });
    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-APP-OK-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '审批冻结项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });
    const line = await apiFetch<{ id: number }>(`/sales-contracts/${sales.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });

    const axis = await approveContractViaFlow(apiFetch, 'sales', sales.id);
    expect(axis.contract.audit_status).toBe('APPROVED');

    const contractUpdate = await apiFetchError(`/sales-contracts/${sales.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        remarks: '审批后尝试直接修改',
      }),
    });
    expect(contractUpdate.status).toBe(409);
    expect(contractUpdate.error).toBe('销售合同已审核通过，原始数据已冻结，请通过变更流程处理');

    const lineDelete = await apiFetchError(`/sales-contracts/${sales.id}/lines/${line.id}`, {
      method: 'DELETE',
    });
    expect(lineDelete.status).toBe(409);
    expect(lineDelete.error).toBe('销售合同已审核通过，原始数据已冻结，请通过变更流程处理');
  });

  it('requires reason when changing an approved purchase contract', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `供应商-变更原因-${randomUUID().slice(0, 6)}`,
        type_code: 'SUPPLIER',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `CHG-P-${randomUUID().slice(0, 8)}`,
        model_name: '采购变更型号',
        standard_price: 100,
      }),
    });
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-CHG-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 100,
        created_at: '2026-03-30',
      }),
    });

    await apiFetch(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });

    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);

    const result = await apiFetchError(`/purchase-contracts/${purchase.id}/change`, {
      method: 'POST',
      body: JSON.stringify({
        total_amount: 120,
      }),
    });

    expect(result.status).toBe(400);
    expect(result.error).toBe('变更原因必填');
  });

  it('supports approved sales contract change flow with version history', async () => {
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: `客户-版本变更-${randomUUID().slice(0, 6)}`,
        type_code: 'CUSTOMER',
      }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: `终端客户-版本变更-${randomUUID().slice(0, 6)}`,
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `CHG-S-${randomUUID().slice(0, 8)}`,
        model_name: '销售变更型号',
        standard_price: 100,
      }),
    });
    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-CHG-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '销售变更项目',
        total_amount: 100,
        signed_date: '2026-03-30',
        warranty_start_date: '2026-03-30',
        warranty_end_date: '2026-03-30',
      }),
    });
    const line = await apiFetch<{ id: number }>(`/sales-contracts/${sales.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });

    await approveContractViaFlow(apiFetch, 'sales', sales.id);

    // 已审核合同的修改走变更单：审批通过后写入合同、记录新版本，合同保持已审核
    const changeResult = await apiFetch<{ success: boolean; audit_status: string; change_request: { status: string } }>(`/sales-contracts/${sales.id}/change`, {
      method: 'POST',
      body: JSON.stringify({
        remarks: '商务条款调整',
        reason: '客户追加采购数量',
        operator: 'Tester',
        lines: [{ id: line.id, product_model_id: product.id, quantity: 2, unit_price: 60 }],
      }),
    });

    expect(changeResult.success).toBe(true);
    expect(changeResult.change_request.status).toBe('APPROVED');
    expect(changeResult.audit_status).toBe('APPROVED');

    const contracts = await apiFetch<any[]>('/sales-contracts');
    const changed = contracts.find((c) => c.id === sales.id);
    expect(Number(changed.total_amount)).toBe(120);
    expect(changed.remarks).toBe('商务条款调整');

    const versions = await apiFetch<Array<{ action: string; reason?: string | null; diff?: { summary?: string } | null }>>(`/sales-contracts/${sales.id}/versions`);

    expect(versions[0].action).toBe('CHANGE_APPLIED');
    expect(versions.some((version) => version.action === 'CHANGE_APPLIED' && version.reason === '客户追加采购数量')).toBe(true);
    expect(versions.some((version) => version.action === 'AUDIT_STATUS')).toBe(true);
    expect(versions.some((version) => typeof version.diff?.summary === 'string' && version.diff.summary.length > 0)).toBe(true);
  });
});
