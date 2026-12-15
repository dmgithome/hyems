import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { approveContractViaFlow } from './helpers/flow';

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

describe('Contracts API (E2E)', () => {
  beforeAll(async () => {
    dbPath = path.join(os.tmpdir(), `ems-it-${randomUUID()}.db`);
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
      // WAL mode may generate -wal/-shm sidecars
      try { fs.unlinkSync(dbPath); } catch {}
      try { fs.unlinkSync(`${dbPath}-wal`); } catch {}
      try { fs.unlinkSync(`${dbPath}-shm`); } catch {}
    }
  });

  it('sales flow: purchase inbound -> sales outbound -> receipt -> invoice -> logs', async () => {
    // 1) Master data
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '供应商A',
        type_code: 'SUPPLIER',
      }),
    });
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({
        name: '客户A',
        type_code: 'CUSTOMER',
      }),
    });

    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({
        name: '终端客户A-1',
      }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `M-${randomUUID().slice(0, 8)}`,
        model_name: '测试型号-1',
        bom: [],
        standard_price: 100,
      }),
    });

    // 2) Purchase contract + line + inbound (execution doc)
    const today = new Date().toISOString().split('T')[0];
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-IT-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 200,
        created_at: today,
      }),
    });
    const purchaseLine = await apiFetch<{ id: number; amount: number }>(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 2,
        unit_price: 100,
      }),
    });
    const inboundSns = [`SN-IT-${randomUUID().slice(0, 6)}-1`, `SN-IT-${randomUUID().slice(0, 6)}-2`];
    await approveContractViaFlow(apiFetch, 'purchase', purchase.id);
    await apiFetch<{ success: boolean; count: number }>(`/purchase-contracts/${purchase.id}/inbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: purchaseLine.id,
        warehouse: '主仓库-A区',
        serial_numbers: inboundSns,
      }),
    });

    // Sanity: devices exist
    const deviceList = await apiFetch<{ data: any[]; total: number; page: number; limit: number }>(
      `/devices?status=STOCK&limit=50&product_model_id=${product.id}`
    );
    expect(deviceList.data.length).toBeGreaterThanOrEqual(2);

    // 3) Sales contract + line + outbound (pick one SN from inbound)
    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-IT-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '测试项目-1',
        total_amount: 100,
        signed_date: today,
        warranty_start_date: today,
        warranty_end_date: today,
      }),
    });
    const salesLine = await apiFetch<{ id: number; amount: number }>(`/sales-contracts/${sales.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 1,
        unit_price: 100,
      }),
    });
    const outboundSn = inboundSns[0];
    await approveContractViaFlow(apiFetch, 'sales', sales.id);
    await apiFetch<{ success: boolean; count: number }>(`/sales-contracts/${sales.id}/outbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: salesLine.id,
        serial_numbers: [outboundSn],
      }),
    });

    // 4) Finance: receipt + invoice
    await apiFetch<{ id: number; received_amount: number; receipt_status: string }>(`/sales-contracts/${sales.id}/receipts`, {
      method: 'POST',
      body: JSON.stringify({
        amount: 50,
        receipt_date: today,
        receipt_method: '银行转账',
        operator: 'IT',
      }),
    });
    await apiFetch<{ id: number; invoiced_amount: number; invoice_status: string }>(`/contracts/${sales.id}/invoices`, {
      method: 'POST',
      body: JSON.stringify({
        contract_type: 'SALES',
        invoice_no: `INV-IT-${randomUUID().slice(0, 8)}`,
        amount: 100,
        invoice_date: today,
        invoice_type: '增值税专用发票',
        operator: 'IT',
      }),
    });

    // 5) Verify sales contract summary fields updated
    const salesContracts = await apiFetch<any[]>('/sales-contracts');
    const sc = salesContracts.find(c => c.id === sales.id);
    expect(sc).toBeTruthy();
    expect(sc.outbound_status).toContain('已完成');
    expect(sc.outbound_status).toContain('1/1');
    expect(Number(sc.received_amount || 0)).toBe(50);
    expect(Number(sc.invoiced_amount || 0)).toBe(100);

    // 6) Stock documents traceability (doc header -> detail -> SN list)
    const docs = await apiFetch<any[]>(`/stock-documents?contractId=${sales.id}&contractType=SALES`);
    expect(docs.length).toBeGreaterThanOrEqual(1);
    const doc = docs[0];
    const docDetail = await apiFetch<any>(`/stock-documents/${doc.id}`);
    const allSns: string[] = (docDetail.lines || []).flatMap((l: any) => l.serial_numbers || []);
    expect(allSns).toContain(outboundSn);

    // 6.1) Stock documents filter API (for independent inbound/outbound modules)
    const inboundDocs = await apiFetch<any[]>(`/stock-documents?direction=IN&businessType=PURCHASE_IN`);
    expect(inboundDocs.length).toBeGreaterThanOrEqual(1);
    expect(inboundDocs[0].direction).toBe('IN');
    expect(inboundDocs[0].business_type).toBe('PURCHASE_IN');

    // 6.2) Filter by customer + terminal customer
    const outboundDocsByTerminal = await apiFetch<any[]>(
      `/stock-documents?direction=OUT&businessType=SALES_OUT&companyId=${customer.id}&terminalCustomerId=${terminal.id}`
    );
    expect(outboundDocsByTerminal.length).toBeGreaterThanOrEqual(1);

    const outboundDocs = await apiFetch<any[]>(`/stock-documents?direction=OUT&businessType=SALES_OUT`);
    expect(outboundDocs.length).toBeGreaterThanOrEqual(1);
    expect(outboundDocs[0].direction).toBe('OUT');
    expect(outboundDocs[0].business_type).toBe('SALES_OUT');

    // 7) Operation logs include receipt + invoice
    const logsRes = await apiFetch<{ data: any[]; total: number }>(`/operation-logs?entityType=SALES_CONTRACT&entityId=${sales.id}&limit=50&offset=0`);
    const actions = new Set((logsRes.data || []).map(l => l.action));
    expect(actions.has('RECEIPT')).toBe(true);
    expect(actions.has('INVOICE_OUT')).toBe(true);
  });

  it('warranty_years: purchase contract auto-calculates warranty dates upon inbound acceptance', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({ name: `维保供应商-${Date.now()}`, type_code: 'SUPPLIER' }),
    });
    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({ model_code: `WAR-${Date.now()}`, model_name: '维保测试主机', material_attribute: 'FINISHED', standard_price: 500 }),
    });
    const pc = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-WAR-${Date.now()}`,
        supplier_id: supplier.id,
        total_amount: 500,
        created_at: '2026-12-14',
        warranty_years: 2,
      }),
    });
    const line = await apiFetch<{ id: number }>(`/purchase-contracts/${pc.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({ product_model_id: product.id, quantity: 1, unit_price: 500 }),
    });
    // 未验收前维保起止日期为空
    let list = await apiFetch<any[]>('/purchase-contracts');
    let cur = list.find((c) => c.id === pc.id);
    expect(cur.warranty_years).toBe(2);
    expect(cur.warranty_start_date).toBeNull();
    expect(cur.warranty_end_date).toBeNull();

    // 审核并通过一步入库（到货验收关闭时入库即验收合格）
    await approveContractViaFlow(apiFetch, 'purchase', pc.id);
    await apiFetch(`/purchase-contracts/${pc.id}/inbound`, {
      method: 'POST',
      body: JSON.stringify({ contract_line_id: line.id, serial_numbers: [`SN-WAR-${Date.now()}`] }),
    });

    list = await apiFetch<any[]>('/purchase-contracts');
    cur = list.find((c) => c.id === pc.id);
    expect(cur.warranty_start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(cur.warranty_end_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number(cur.warranty_end_date.slice(0, 4)) - Number(cur.warranty_start_date.slice(0, 4))).toBe(2);
  });
});
