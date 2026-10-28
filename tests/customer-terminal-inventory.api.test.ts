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

describe('Customer + terminal customer inventory (E2E)', () => {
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
      try { fs.unlinkSync(dbPath); } catch {}
      try { fs.unlinkSync(`${dbPath}-wal`); } catch {}
      try { fs.unlinkSync(`${dbPath}-shm`); } catch {}
    }
  });

  it('inventory is derived from stock_movements by company + terminal customer', async () => {
    const supplier = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({ name: '供应商A', type_code: 'SUPPLIER' }),
    });
    const customer = await apiFetch<{ id: number }>('/companies', {
      method: 'POST',
      body: JSON.stringify({ name: '客户A', type_code: 'CUSTOMER' }),
    });
    const terminal = await apiFetch<{ id: number }>(`/companies/${customer.id}/terminal-customers`, {
      method: 'POST',
      body: JSON.stringify({ name: '终端客户A-1' }),
    });

    const product = await apiFetch<{ id: number }>('/products', {
      method: 'POST',
      body: JSON.stringify({
        model_code: `M-${randomUUID().slice(0, 8)}`,
        model_name: '测试耗材-1',
        bom: [],
        standard_price: 10,
        material_attribute: 'PART',
      }),
    });

    const today = new Date().toISOString().split('T')[0];
    const purchase = await apiFetch<{ id: number }>('/purchase-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `PO-IT-${randomUUID().slice(0, 8)}`,
        supplier_id: supplier.id,
        total_amount: 20,
        created_at: today,
      }),
    });
    const purchaseLine = await apiFetch<{ id: number; amount: number }>(`/purchase-contracts/${purchase.id}/lines`, {
      method: 'POST',
      body: JSON.stringify({
        product_model_id: product.id,
        quantity: 2,
        unit_price: 10,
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

    const sales = await apiFetch<{ id: number }>('/sales-contracts', {
      method: 'POST',
      body: JSON.stringify({
        contract_no: `SO-IT-${randomUUID().slice(0, 8)}`,
        customer_id: customer.id,
        terminal_customer_id: terminal.id,
        project_name: '测试项目-库存',
        total_amount: 10,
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
        unit_price: 10,
      }),
    });

    await approveContractViaFlow(apiFetch, 'sales', sales.id);

    await apiFetch<{ success: boolean; count: number }>(`/sales-contracts/${sales.id}/outbound`, {
      method: 'POST',
      body: JSON.stringify({
        contract_line_id: salesLine.id,
        serial_numbers: [inboundSns[0]],
      }),
    });

    const inv = await apiFetch<any[]>(
      `/customer-terminal-consumables/inventory?companyId=${customer.id}&terminalCustomerId=${terminal.id}`
    );
    expect(inv.length).toBeGreaterThanOrEqual(1);
    const row = inv.find(r => Number(r.product_model_id) === product.id);
    expect(row).toBeTruthy();
    // After one sales outbound, customer inventory should be +1
    expect(Number(row.quantity)).toBe(1);
  });
});

