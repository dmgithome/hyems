


import { 
    PurchaseContract, Company, ProductModel, SalesContract, Device, InventorySummary, 
    DeviceTimelineEvent, RepairTicket, ReturnOrder, LoanOrder, OneTimePurchase, 
    ImprovementSuggestion, EnumType, CustomFieldDefinition, StockMovement, StockDocument,
    StockDocumentDetail,
    // 新增类型导入
    ContractLine, PurchaseContractLine, SalesContractLine,
    PaymentRecord, ReceiptRecord, InvoiceRecord, OperationLog,
    DashboardEnhancedStats, RepairTicketExtended, DeviceRepairHistory,
    // 动态列增强类型
    DynamicColumn, DynamicFilter
} from '../types';
import type {
    PurchaseContractCreateInput,
    PurchaseContractUpdateInput,
    SalesContractCreateInput,
    SalesContractUpdateInput,
    ContractLineCreateInput,
    ContractLineUpdateInput,
    PurchaseInboundInput,
    SalesOutboundInput,
    StockOperationResult,
    ContractLineCreateResult,
    ContractLineUpdateResult,
    PaymentCreateInput,
    ReceiptCreateInput,
    InvoiceCreateInput,
    PaymentCreateResult,
    ReceiptCreateResult,
    InvoiceCreateResult,
} from '../shared/schemas/contract';

const API_URL = 'http://localhost:3001/api';

// --- MOCK STORAGE HELPERS (Fallback) ---
const STORAGE_KEYS = {
    COMPANIES: 'ems_companies',
    PRODUCTS: 'ems_products',
    PURCHASE_CONTRACTS: 'ems_purchase_contracts',
    SALES_CONTRACTS: 'ems_sales_contracts',
    DEVICES: 'ems_devices',
    REPAIRS: 'ems_repairs',
    RETURNS: 'ems_returns',
    LOANS: 'ems_loans',
    OTP: 'ems_otp',
    IMPROVEMENTS: 'ems_improvements',
    ENUMS: 'ems_enums',
    CUSTOM_FIELDS: 'ems_custom_fields',
    MOVEMENTS: 'ems_movements'
};

const mockStore = {
    get: (key: string) => {
        try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
    },
    set: (key: string, val: any) => localStorage.setItem(key, JSON.stringify(val)),
    add: (key: string, item: any) => {
        const list = mockStore.get(key);
        const newItem = { ...item, id: Date.now() };
        list.push(newItem);
        mockStore.set(key, list);
        return newItem;
    },
    update: (key: string, id: number, updates: any) => {
        const list = mockStore.get(key);
        const idx = list.findIndex((i: any) => i.id === id);
        if (idx !== -1) {
            list[idx] = { ...list[idx], ...updates };
            mockStore.set(key, list);
            return list[idx];
        }
        return null;
    },
    delete: (key: string, id: number) => {
         const list = mockStore.get(key);
         mockStore.set(key, list.filter((i: any) => i.id !== id));
    }
};

// --- MOCK ROUTER ---
// Simulates backend logic when server is unreachable
async function handleMockRequest(endpoint: string, method: string, body?: any) {
    console.log(`[MockFallback] Handling ${method} ${endpoint}`);
    await new Promise(r => setTimeout(r, 300)); // Simulate network latency

    // 1. COMPANIES
    if (endpoint === '/companies') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.COMPANIES);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.COMPANIES, body);
    }
    if (endpoint.startsWith('/companies/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') return mockStore.update(STORAGE_KEYS.COMPANIES, id, body);
        if (method === 'DELETE') return mockStore.delete(STORAGE_KEYS.COMPANIES, id);
    }

    // 2. PRODUCTS
    if (endpoint === '/products') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.PRODUCTS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.PRODUCTS, body);
    }
    if (endpoint.startsWith('/products/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') return mockStore.update(STORAGE_KEYS.PRODUCTS, id, body);
        if (method === 'DELETE') return mockStore.delete(STORAGE_KEYS.PRODUCTS, id);
    }

    // 3. CONTRACTS
    if (endpoint === '/purchase-contracts') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.PURCHASE_CONTRACTS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.PURCHASE_CONTRACTS, body);
    }
    if (endpoint.startsWith('/purchase-contracts/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') return mockStore.update(STORAGE_KEYS.PURCHASE_CONTRACTS, id, body);
    }
    if (endpoint === '/sales-contracts') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.SALES_CONTRACTS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.SALES_CONTRACTS, body);
    }
    if (endpoint.startsWith('/sales-contracts/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') return mockStore.update(STORAGE_KEYS.SALES_CONTRACTS, id, body);
    }

    // 4. DEVICES
    if (endpoint.startsWith('/devices')) {
        if (method === 'GET') {
            const devices = mockStore.get(STORAGE_KEYS.DEVICES);
            // Return paginated structure even for mock
            return {
                data: devices,
                total: devices.length,
                page: 1,
                limit: 1000
            };
        }
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.DEVICES, body);
    }
    if (endpoint.startsWith('/devices/')) {
         const id = Number(endpoint.split('/').pop());
         if (method === 'PUT') return mockStore.update(STORAGE_KEYS.DEVICES, id, body);
    }

    // 5. ENUMS
    if (endpoint === '/enums') {
        if (method === 'GET') {
            const data = mockStore.get(STORAGE_KEYS.ENUMS);
            // Seed defaults if empty
            if (data.length === 0) {
                 const defaults = [
                     { code: 'COMPANY_TYPE', name: '企业类型', items: [{id: 'SUPPLIER', label: '供应商', color: 'blue'}, {id: 'CUSTOMER', label: '客户', color: 'green'}] },
                     { code: 'MATERIAL_ATTRIBUTE', name: '物料属性', items: [{id: 'FINISHED', label: '成品', color: 'indigo'}, {id: 'PART', label: '原材料', color: 'slate'}] }
                 ];
                 mockStore.set(STORAGE_KEYS.ENUMS, defaults);
                 return defaults;
            }
            return data;
        }
    }
    
    // 6. MODULES (Repairs, Loans, etc)
    if (endpoint === '/repairs') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.REPAIRS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.REPAIRS, body);
    }
    if (endpoint.startsWith('/repairs/')) {
        const id = Number(endpoint.split('/')[2]); // /repairs/123/status
        return mockStore.update(STORAGE_KEYS.REPAIRS, id, { status_name: body.status });
    }

    if (endpoint === '/returns') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.RETURNS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.RETURNS, body);
    }
     if (endpoint.startsWith('/returns/')) {
         const id = Number(endpoint.split('/')[2]);
         return mockStore.update(STORAGE_KEYS.RETURNS, id, { status: 'COMPLETED', ...body });
     }

    if (endpoint === '/loans') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.LOANS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.LOANS, { ...body, status: 'ACTIVE', start_date: new Date().toISOString().split('T')[0] });
    }
    if (endpoint.startsWith('/loans/')) {
        const id = Number(endpoint.split('/')[2]);
        return mockStore.update(STORAGE_KEYS.LOANS, id, { status: 'RETURNED', return_date: new Date().toISOString().split('T')[0] });
    }
    
    if (endpoint === '/onetime') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.OTP);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.OTP, body);
    }
    
    if (endpoint === '/improvements') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.IMPROVEMENTS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.IMPROVEMENTS, { ...body, created_at: new Date().toISOString().split('T')[0] });
    }

    // 7. CUSTOM FIELDS
    // 7.1 列表显示字段查询 (动态列增强)
    // Requirements: 1.2, 2.1, 2.2
    if (endpoint.startsWith('/custom-fields/list-columns')) {
        const type = endpoint.split('?type=')[1];
        if (method === 'GET') {
            const all = mockStore.get(STORAGE_KEYS.CUSTOM_FIELDS);
            // 过滤列表显示字段，按 display_order 排序
            // 优先使用 display_locations，兼容旧的 show_in_list 配置
            return all
                .filter((f: any) => {
                    if (f.entity_type !== type) return false;
                    // 优先检查 display_locations
                    if (f.display_locations && f.display_locations.length > 0) {
                        return f.display_locations.includes('LIST');
                    }
                    // 兼容旧配置
                    return f.show_in_list;
                })
                .sort((a: any, b: any) => (a.display_order || 0) - (b.display_order || 0));
        }
    }
    // 7.2 通用自定义字段 CRUD
    if (endpoint.startsWith('/custom-fields')) {
        const type = endpoint.split('?type=')[1];
        if (method === 'GET') {
            const all = mockStore.get(STORAGE_KEYS.CUSTOM_FIELDS);
            return type ? all.filter((f:any) => f.entity_type === type) : all;
        }
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.CUSTOM_FIELDS, body);
        if (method === 'PUT') {
            const id = Number(endpoint.split('/')[2]);
            return mockStore.update(STORAGE_KEYS.CUSTOM_FIELDS, id, body);
        }
        if (method === 'DELETE') {
             const id = Number(endpoint.split('/')[2]);
             return mockStore.delete(STORAGE_KEYS.CUSTOM_FIELDS, id);
        }
    }

    // 8. STATS
    if (endpoint === '/stats') {
        const devices = mockStore.get(STORAGE_KEYS.DEVICES);
        return {
            totalInventoryCount: devices.filter((d:any) => d.status_name === '在库').length,
            lowStockItems: 2,
            pendingReturns: mockStore.get(STORAGE_KEYS.RETURNS).filter((r:any) => r.status === 'PENDING').length,
            activeLoans: mockStore.get(STORAGE_KEYS.LOANS).filter((l:any) => l.status === 'ACTIVE').length,
            monthlyMovement: [
                { name: 'Jan', in: 400, out: 240 },
                { name: 'Feb', in: 300, out: 139 },
                { name: 'Mar', in: 200, out: 980 }
            ]
        }
    }
    
    // 8.1 ENHANCED STATS (Dashboard 增强统计)
    if (endpoint === '/stats/dashboard-enhanced') {
        return {
            purchase: {
                pendingDeliveryCount: 0,
                pendingPaymentAmount: 0,
                pendingInvoiceAmount: 0
            },
            sales: {
                pendingShipmentCount: 0,
                pendingReceiptAmount: 0,
                pendingInvoiceAmount: 0
            },
            warrantyExpiring: [],
            repairStats: {
                byCategory: [],
                topProducts: []
            }
        };
    }
    
    // 9. LOGS & HISTORY
    if (endpoint.startsWith('/contract-logs') || endpoint.startsWith('/device-history')) {
        return [];
    }

    // Default
    return [];
}


// --- CORE REQUEST HANDLER ---
async function request(endpoint: string, options: RequestInit = {}) {
    try {
        // Attempt Real Backend
        const res = await fetch(`${API_URL}${endpoint}`, options);
        if (!res.ok) {
            // Handle backend errors (4xx, 5xx)
            const errText = await res.text();
            let errJson;
            try { errJson = JSON.parse(errText); } catch(e) {}
            
            throw new Error(errJson?.error || `Server Error: ${res.status}`);
        }
        return await res.json();
    } catch (e) {
        // Only fallback to mock if connection refused (fetch failed completely), 
        // NOT if server returned 409/500 explicitly.
        if (e instanceof TypeError && e.message.includes('Failed to fetch')) {
             const method = options.method || 'GET';
             const body = options.body ? JSON.parse(options.body as string) : undefined;
             console.log(`[API] Backend unreachable. Using local mock for ${method} ${endpoint}`);
             return handleMockRequest(endpoint, method, body);
        }
        throw e; // Re-throw server errors
    }
}

export const generateCode = (prefix: string) => {
    const date = new Date().toISOString().replace(/[-T:\.Z]/g, '').slice(0, 8); 
    const rand = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    return `${prefix}-${date}-${rand}`;
};

export interface PaginatedResponse<T> {
    data: T[];
    total: number;
    page: number;
    limit: number;
}

export const api = {
    // Companies
    getCompanies: () => request('/companies'),
    createCompany: (data: Partial<Company>) => request('/companies', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    updateCompany: (id: number, data: Partial<Company>) => request(`/companies/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    deleteCompany: (id: number) => request(`/companies/${id}`, { method: 'DELETE' }),

    // Products
    getProducts: () => request('/products'),
    createProduct: (data: any) => request('/products', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    updateProduct: (id: number, data: any) => request(`/products/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    deleteProduct: (id: number) => request(`/products/${id}`, { method: 'DELETE' }),

    // Purchase Contracts
    getPurchaseContracts: () => request('/purchase-contracts'),
    createPurchaseContract: (data: PurchaseContractCreateInput) =>
        request('/purchase-contracts', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<{ id: number }>,
    updatePurchaseContract: (id: number, data: PurchaseContractUpdateInput) =>
        request(`/purchase-contracts/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<{ success: boolean }>,
    purchaseContractInbound: (id: number, data: PurchaseInboundInput) =>
        request(`/purchase-contracts/${id}/inbound`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<StockOperationResult>,
    getContractLogs: (id: number) => request(`/contract-logs/${id}`),

    // Sales Contracts
    getSalesContracts: () => request('/sales-contracts'),
    createSalesContract: (data: SalesContractCreateInput) =>
        request('/sales-contracts', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<{ id: number }>,
    updateSalesContract: (id: number, data: SalesContractUpdateInput) =>
        request(`/sales-contracts/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<{ success: boolean }>,
    salesContractOutbound: (id: number, data: SalesOutboundInput) =>
        request(`/sales-contracts/${id}/outbound`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<StockOperationResult>,
    
    // Devices
    getDevices: (params?: { page?: number, limit?: number, q?: string, status?: string, product_model_id?: number }) => {
        const qs = new URLSearchParams();
        if(params?.page) qs.append('page', params.page.toString());
        if(params?.limit) qs.append('limit', params.limit.toString());
        if(params?.q) qs.append('q', params.q);
        if(params?.status) qs.append('status', params.status);
        if(params?.product_model_id) qs.append('product_model_id', params.product_model_id.toString());
        return request(`/devices?${qs.toString()}`) as Promise<PaginatedResponse<Device>>;
    },
    updateDevice: (id: number, data: any) => request(`/devices/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    getDeviceHistory: (sn: string) => request(`/device-history/${sn}`),
    
    // Inventory & Stats
    getInventory: () => request('/inventory'),
    getMovements: () => request('/movements'),
    getStats: () => request('/stats'),
    getStockDocuments: (contractId: number, contractType: 'PURCHASE' | 'SALES') => {
        const qs = new URLSearchParams();
        qs.append('contractId', contractId.toString());
        qs.append('contractType', contractType);
        return request(`/stock-documents?${qs.toString()}`) as Promise<StockDocument[]>;
    },
    getStockDocumentDetail: (docId: number) =>
        request(`/stock-documents/${docId}`) as Promise<StockDocumentDetail>,
    
    // Enums
    getEnums: () => request('/enums'),
    createEnumType: (data: any) => request('/enums', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ type: 'TYPE', ...data }) }),
    updateEnumType: (code: string, data: any) => request(`/enums/${code}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    deleteEnumType: (code: string) => request(`/enums/${code}`, { method: 'DELETE' }),
    addEnumItem: (typeCode: string, item: any) => request(`/enums/${typeCode}/items`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(item) }),
    updateEnumItem: (typeCode: string, itemId: string, item: any) => request(`/enums/${typeCode}/items/${itemId}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(item) }),
    deleteEnumItem: (typeCode: string, itemId: string) => request(`/enums/${typeCode}/items/${itemId}`, { method: 'DELETE' }),

    // Custom Fields
    getCustomFields: (entityType: string) => request(`/custom-fields?type=${entityType}`) as Promise<CustomFieldDefinition[]>, 
    createCustomField: (data: Partial<CustomFieldDefinition>) => request('/custom-fields', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<CustomFieldDefinition>,
    updateCustomField: (id: number, data: Partial<CustomFieldDefinition>) => request(`/custom-fields/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }) as Promise<CustomFieldDefinition>,
    deleteCustomField: (id: number) => request(`/custom-fields/${id}`, { method: 'DELETE' }),
    
    // 获取列表显示字段（动态列增强）
    // Requirements: 1.2, 1.3
    // 返回 show_in_list=true 的字段，按 display_order 排序
    getListColumns: (entityType: string) => request(`/custom-fields/list-columns?type=${entityType}`) as Promise<CustomFieldDefinition[]>,
    
    // Modules
    getRepairs: () => request('/repairs'),
    createRepair: (data: any) => request('/repairs', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    updateRepairStatus: (id: number, status: string, technician?: string) => request(`/repairs/${id}/status`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ status, technician }) }),
    
    getReturnOrders: () => request('/returns'),
    createReturnOrder: (data: any) => request('/returns', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    processReturn: (id: number, data: any) => request(`/returns/${id}/process`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    
    getLoanOrders: () => request('/loans'),
    createLoanOrder: (data: any) => request('/loans', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    closeLoanOrder: (id: number) => request(`/loans/${id}/close`, { method: 'PUT' }),
    
    getOneTimePurchases: () => request('/onetime'),
    createOneTimePurchase: (data: any) => request('/onetime', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    
    getImprovements: () => request('/improvements'),
    createImprovement: (data: any) => request('/improvements', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),

    // ============================================
    // 合同明细行 API
    // Requirements: 1.1, 1.2, 3.1, 3.2
    // ============================================
    
    // 采购合同明细行
    getPurchaseContractLines: (contractId: number) => 
        request(`/purchase-contracts/${contractId}/lines`) as Promise<PurchaseContractLine[]>,
    createPurchaseContractLine: (contractId: number, data: ContractLineCreateInput) => 
        request(`/purchase-contracts/${contractId}/lines`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<ContractLineCreateResult>,
    updatePurchaseContractLine: (contractId: number, lineId: number, data: ContractLineUpdateInput) => 
        request(`/purchase-contracts/${contractId}/lines/${lineId}`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<ContractLineUpdateResult>,
    deletePurchaseContractLine: (contractId: number, lineId: number) => 
        request(`/purchase-contracts/${contractId}/lines/${lineId}`, { method: 'DELETE' }) as Promise<{ success: boolean }>,

    // 销售合同明细行
    getSalesContractLines: (contractId: number) => 
        request(`/sales-contracts/${contractId}/lines`) as Promise<SalesContractLine[]>,
    createSalesContractLine: (contractId: number, data: ContractLineCreateInput) => 
        request(`/sales-contracts/${contractId}/lines`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<ContractLineCreateResult>,
    updateSalesContractLine: (contractId: number, lineId: number, data: ContractLineUpdateInput) => 
        request(`/sales-contracts/${contractId}/lines/${lineId}`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<ContractLineUpdateResult>,
    deleteSalesContractLine: (contractId: number, lineId: number) => 
        request(`/sales-contracts/${contractId}/lines/${lineId}`, { method: 'DELETE' }) as Promise<{ success: boolean }>,

    // ============================================
    // 付款/收款记录 API
    // Requirements: 2.1, 2.2, 4.1, 4.2
    // ============================================
    
    // 付款记录（采购合同）
    getPaymentRecords: (contractId: number) => 
        request(`/purchase-contracts/${contractId}/payments`) as Promise<PaymentRecord[]>,
    createPaymentRecord: (contractId: number, data: PaymentCreateInput) => 
        request(`/purchase-contracts/${contractId}/payments`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<PaymentCreateResult>,

    // 收款记录（销售合同）
    getReceiptRecords: (contractId: number) => 
        request(`/sales-contracts/${contractId}/receipts`) as Promise<ReceiptRecord[]>,
    createReceiptRecord: (contractId: number, data: ReceiptCreateInput) => 
        request(`/sales-contracts/${contractId}/receipts`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<ReceiptCreateResult>,

    // ============================================
    // 发票记录 API
    // Requirements: 2.1, 4.1
    // ============================================
    
    // 获取发票记录（支持采购/销售合同）
    getInvoiceRecords: (contractId: number, contractType: 'PURCHASE' | 'SALES') => {
        const qs = new URLSearchParams();
        qs.append('type', contractType);
        return request(`/contracts/${contractId}/invoices?${qs.toString()}`) as Promise<InvoiceRecord[]>;
    },
    createInvoiceRecord: (contractId: number, data: InvoiceCreateInput) => 
        request(`/contracts/${contractId}/invoices`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<InvoiceCreateResult>,

    // ============================================
    // 操作日志 API
    // Requirements: 6.3
    // ============================================
    
    // 获取操作日志（支持按实体类型和ID筛选）
    // 后端返回分页结构 { data, total, limit, offset }，这里解包为数组供前端直接使用
    getOperationLogs: async (params?: { entityType?: string; entityId?: number }) => {
        const qs = new URLSearchParams();
        if (params?.entityType) qs.append('entityType', params.entityType);
        if (params?.entityId) qs.append('entityId', params.entityId.toString());
        const queryString = qs.toString();
        const res: any = await request(`/operation-logs${queryString ? '?' + queryString : ''}`);
        if (Array.isArray(res)) return res as OperationLog[];
        return (res?.data || []) as OperationLog[];
    },

    // ============================================
    // Dashboard 增强统计 API
    // Requirements: 7.1, 7.2, 7.3, 7.4
    // ============================================
    
    // 获取增强统计数据
    getDashboardEnhancedStats: () => 
        request('/stats/dashboard-enhanced') as Promise<DashboardEnhancedStats>,

    // ============================================
    // 维修工单扩展 API
    // Requirements: 5.1, 5.2, 5.5
    // ============================================
    
    // 更新维修工单（支持扩展字段）
    updateRepair: (id: number, data: Partial<RepairTicketExtended>) => 
        request(`/repairs/${id}`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }) as Promise<RepairTicketExtended>,

    // 获取设备维修历史
    getDeviceRepairHistory: (sn: string) => 
        request(`/devices/${encodeURIComponent(sn)}/repairs`) as Promise<DeviceRepairHistory>,
};
