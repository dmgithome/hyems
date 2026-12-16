


import { 
    PurchaseContract, Company, CompanyInput, ProductModel, SalesContract, Device, InventorySummary, 
    DeviceTimelineEvent, RepairTicket, ReturnOrder, ReturnProcessResult, LoanOrder, OneTimePurchase, 
    ImprovementSuggestion, EnumType, CustomFieldDefinition, StockMovement, StockDocument,
    StockDocumentDetail,
    // 新增类型导入
    ContractLine, PurchaseContractLine, SalesContractLine,
    PaymentRecord, ReceiptRecord, InvoiceRecord, OperationLog,
    DashboardEnhancedStats, RepairTicketExtended, DeviceRepairHistory,
    // 动态列增强类型
    DynamicColumn, DynamicFilter,
    TerminalCustomer,
    TerminalCustomerStats,
    ContractVersion,
    // 出借合同和押金管理类型
    LoanContract, DepositRecord, LoanContractStatus, DepositRecordType, DataScopeType
} from '../types';
import type {
    PurchaseContractCreateInput,
    PurchaseContractChangeInput,
    PurchaseContractUpdateInput,
    SalesContractCreateInput,
    SalesContractChangeInput,
    SalesContractUpdateInput,
    ContractLineCreateInput,
    ContractLineUpdateInput,
    PurchaseInboundInput,
    SalesOutboundInput,
    StockOperationResult,
    StockExecBatchInput,
    ContractLineCreateResult,
    ContractLineUpdateResult,
    PaymentCreateInput,
    ReceiptCreateInput,
    InvoiceCreateInput,
    PaymentCreateResult,
    ReceiptCreateResult,
    InvoiceCreateResult,
} from '../shared/schemas/contract';
import { getCompanyTypeLabel } from '../shared/domain/company';
import { notifyRefresh, useStore } from '../store/useStore';
import type { RefreshDomain } from '../store/useStore';
import type {
    CurrentUser, Department, Role, UserDetail, UserSummary, UserInput, Delegation, HandoverPreview,
    FlowStepConfig, AutoConditionDef, ContractDateField, WorkCalendarView, FlowContractType, FlowAxis, FlowPreview,
    MyTaskItem, ContractTrackingRow, TrackingBoard,
    AttachmentItem, PaymentTermDraft, PaymentTermPresets, PaymentTermsView, StockReverseCheck,
    // 仓储作业（S5）
    Warehouse, WarehouseDetail, WarehouseInput, BinLabels, StockSummary, StockSerialRow, StockSettingsInput,
    InspectionLine, InspectionResultInput, ReservationsView, ReservationCreateInput,
    TransferOrder, TransferCreateInput, TransferReceiveInput, MaterialIssue, MaterialIssueCreateInput,
    ScrapOrder, ScrapInput, ConfirmConfigs, ConfirmFlowView, MyConfirmTask, ConfirmTaskDetail,
    StocktakeListItem, StocktakeDetail, StocktakeCreateInput, StocktakeProgress, StocktakeDiffsView,
    StocktakeSchedule, StocktakeScheduleInput, AssetCheck, BinMoveInput, StocktakeScanInput, StocktakeScanResult,
    // 现场运维（S6）
    SiteProfileRow, SiteProfile, SiteProfileInput, SiteOpenWork, SiteLocation, SiteLocationInput, DeviceSiteView,
    CheckItem, CheckItemInput, PlanRule, RepairLevelRule, EmergencyPlanSetting, AnnualPlanView, SopGuide, QuizQuestion,
    SiteConfirmation, SiteConfirmRequest, Acceptance, AcceptanceCandidate, AcceptanceContract, AcceptanceCreateInput, AcceptanceConfirmInput,
    MaintenancePlan, InspectionRecordRow, InspectionRecord, SiteIssue, SiteIssueInput, RepairSiteView, RepairOut,
    Training, TrainingInput, AttendeeInput, NewStaff, SpdCheck, SpdCheckInput, AssessmentBoard,
    MonthlyReport, MonthlyReportListItem, MonthlyReportInput,
    InspectionConfirmModeSetting, BatchCompleteResult, BatchPlanUpdateResult, BatchConfirmResult,
} from '../types';
import type { ConfirmBizType, ConfirmStepConfig } from '../shared/domain/confirmFlow';
import type { AcceptanceTest, CheckResultInput, DeviceCategory, ExamItem } from '../shared/domain/siteOps';
import type { SlaConfig } from '../shared/domain/repairSla';
import type { PermissionDef } from '../shared/domain/permissions';
import type { ImportBatch, ImportCommitResult, ImportKind, ImportKindView, ImportParseResult, ImportPreviewResult, ImportUndoCheck, ImportUndoResult, SourceRow } from '../shared/domain/openingImport';
import type { SerialLookupContext, SerialLookupRow } from '../shared/domain/serialEntry';
import type { TodoItem, TodoType } from '../shared/domain/myTodos';

/** 待执行合同（GET /mobile/stock-tasks） */
export interface ContractStockTask {
    contract_type: 'PURCHASE' | 'SALES';
    contract_id: number;
    contract_no: string;
    partner_name: string | null;
    terminal_customer_name: string | null;
    delivery_deadline: string | null;
    lines: Array<{ id: number; product_model_id: number; product_name: string; model_code: string | null; quantity: number; done: number; remaining: number }>;
}

/** 库位管理开关；stock_in_bins：已记在库位上的库存件数；warning：关闭时（或已启用时关闭）的提示 */
export interface BinManagementSetting {
    enabled: boolean;
    stock_in_bins: number;
    warning: string | null;
}

/** 功能区管理开关；stock_in_zones：系统功能区（待检/不合格/维修/在途）上的在库件数 */
export interface ZoneManagementSetting {
    enabled: boolean;
    stock_in_zones: number;
    warning: string | null;
}

/** 整单入库 / 出库结果 */
export interface StockExecBatchResult {
    success: boolean;
    count: number;
    doc_no: string;
    doc_id: number;
    lines: Array<{ contract_line_id: number; product_name: string; quantity: number; serial_numbers: string[] }>;
}

// 开发时由 Vite 代理到后端（同源，登录 Cookie 直接生效）
const API_URL = '/api';
// 后端不可用时是否退回本地演示数据（仅演示用，正式使用必须走后端权限校验）
const USE_MOCK_FALLBACK = import.meta.env.VITE_API_MOCK === '1';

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

const getDefaultMockEnums = (): EnumType[] => {
    const defaults: EnumType[] = [
        { code: 'COMPANY_TYPE', name: '企业类型', items: [
            {id: 'SUPPLIER', label: '供应商', color: 'info'},
            {id: 'CUSTOMER', label: '客户', color: 'success'},
            {id: 'LOGISTICS', label: '物流商', color: 'warning'},
            {id: 'MANUFACTURER', label: '生产商', color: 'info'},
            {id: 'TERMINAL_CUSTOMER', label: '终端客户', color: 'info'}
        ] },
        { code: 'MATERIAL_ATTRIBUTE', name: '物料属性', items: [{id: 'FINISHED', label: '成品', color: 'info'}, {id: 'PART', label: '原材料', color: 'neutral'}] },
        {
            code: 'WAREHOUSE',
            name: '仓库',
            items: [
                { id: '主仓库-A区', label: '主仓库-A区', color: 'info' },
                { id: '主仓库-B区', label: '主仓库-B区', color: 'info' },
                { id: '备件仓库', label: '备件仓库', color: 'success' },
            ],
        } as any,
    ];

    return defaults;
};

const ensureMockEnums = (): EnumType[] => {
    const data = mockStore.get(STORAGE_KEYS.ENUMS) as EnumType[];
    if (data.length > 0) return data;
    const defaults = getDefaultMockEnums();
    mockStore.set(STORAGE_KEYS.ENUMS, defaults);
    return defaults;
};

const getMockCompanyTypeItems = () =>
    ensureMockEnums().find((item) => item.code === 'COMPANY_TYPE')?.items;

// --- MOCK ROUTER ---
// Simulates backend logic when server is unreachable
async function handleMockRequest(endpoint: string, method: string, body?: any) {
    console.log(`[MockFallback] Handling ${method} ${endpoint}`);
    await new Promise(r => setTimeout(r, 300)); // Simulate network latency

    // 1. COMPANIES
    if (endpoint === '/companies') {
        if (method === 'GET') {
            return (mockStore.get(STORAGE_KEYS.COMPANIES) as Company[]).map((company) => ({
                ...company,
                company_type_name: getCompanyTypeLabel(company, getMockCompanyTypeItems()) || null,
            }));
        }
        if (method === 'POST') {
            const company = {
                ...body,
                company_type_name: getCompanyTypeLabel(body || {}, getMockCompanyTypeItems()) || null,
            };
            return mockStore.add(STORAGE_KEYS.COMPANIES, company);
        }
    }
    if (endpoint.startsWith('/companies/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') {
            const company = {
                ...body,
                company_type_name: getCompanyTypeLabel(body || {}, getMockCompanyTypeItems()) || null,
            };
            return mockStore.update(STORAGE_KEYS.COMPANIES, id, company);
        }
        if (method === 'DELETE') return mockStore.delete(STORAGE_KEYS.COMPANIES, id);
    }

    // 1.1 TERMINAL CUSTOMERS
    if (endpoint.match(/^\/companies\/(\d+)\/terminal-customers$/)) {
        const companyId = Number(endpoint.split('/')[2]);
        const key = `ems_terminal_customers_${companyId}`;
        if (method === 'GET') return mockStore.get(key);
        if (method === 'POST') return mockStore.add(key, { ...body, company_id: companyId });
    }
    if (endpoint.match(/^\/companies\/(\d+)\/terminal-customers\/(\d+)$/)) {
        const parts = endpoint.split('/');
        const companyId = Number(parts[2]);
        const terminalId = Number(parts[4]);
        const key = `ems_terminal_customers_${companyId}`;
        if (method === 'PUT') return mockStore.update(key, terminalId, body);
        if (method === 'DELETE') return mockStore.delete(key, terminalId);
    }

    // Terminal customer stats (终端客户业务统计)
    if (endpoint.match(/^\/terminal-customers\/(\d+)\/stats$/) && method === 'GET') {
        const terminalCustomerId = Number(endpoint.split('/')[2]);
        return {
            terminal_customer_id: terminalCustomerId,
            terminal_customer_name: '',
            sales_contracts: { count: 0, amount: 0 },
            repair_tickets: { count: 0 },
            return_orders: { count: 0 },
            loan_orders: { count: 0 },
            improvement_suggestions: { count: 0 },
            inventory: { product_models: 0, total_quantity: 0 }
        };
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
    if (endpoint.match(/^\/purchase-contracts\/(\d+)\/versions$/) && method === 'GET') {
        return [];
    }
    if (endpoint.match(/^\/purchase-contracts\/(\d+)\/change$/) && method === 'POST') {
        const contractId = Number(endpoint.split('/')[2]);
        mockStore.update(STORAGE_KEYS.PURCHASE_CONTRACTS, contractId, {
            ...body,
            audit_status: 'DRAFT',
            approved_at: null,
            approved_by: null,
        });
        return { success: true, audit_status: 'DRAFT' };
    }
    if (endpoint.startsWith('/purchase-contracts/')) {
        const id = Number(endpoint.split('/').pop());
        if (method === 'PUT') return mockStore.update(STORAGE_KEYS.PURCHASE_CONTRACTS, id, body);
    }
    if (endpoint === '/sales-contracts') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.SALES_CONTRACTS);
        if (method === 'POST') return mockStore.add(STORAGE_KEYS.SALES_CONTRACTS, body);
    }
    if (endpoint.match(/^\/sales-contracts\/(\d+)\/versions$/) && method === 'GET') {
        return [];
    }
    if (endpoint.match(/^\/sales-contracts\/(\d+)\/change$/) && method === 'POST') {
        const contractId = Number(endpoint.split('/')[2]);
        mockStore.update(STORAGE_KEYS.SALES_CONTRACTS, contractId, {
            ...body,
            audit_status: 'DRAFT',
            approved_at: null,
            approved_by: null,
        });
        return { success: true, audit_status: 'DRAFT' };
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
            return ensureMockEnums();
        }
    }
    
    // 6. MODULES (Repairs, Loans, etc)
    if (endpoint === '/repairs') {
        if (method === 'GET') return mockStore.get(STORAGE_KEYS.REPAIRS);
        if (method === 'POST') {
            // Frontend expects repair_tickets shape
            const now = new Date().toISOString().split('T')[0];
            const newItem = {
                id: Date.now(),
                ticket_no: body.ticket_no,
                device_sn: body.deviceSn,
                device_id: 0,
                product_name: '',
                customer_id: body.customerId,
                customer_name: '',
                issue_description: body.issue,
                status_id: 'PENDING',
                status_name: '待处理',
                created_at: now,
                technician: body.technician || '',
                problem_category: body.problem_category,
                fault_reason: body.fault_reason,
                solution: body.solution,
                parts_replaced: body.parts_replaced,
                repair_cost: body.repair_cost,
                result_notes: body.result_notes,
                custom_fields: body.custom_fields || {},
            };
            const list = mockStore.get(STORAGE_KEYS.REPAIRS);
            list.push(newItem);
            mockStore.set(STORAGE_KEYS.REPAIRS, list);
            return { id: newItem.id };
        }
    }
    if (endpoint.startsWith('/repairs/')) {
        const id = Number(endpoint.split('/')[2]); // /repairs/123/status
        // Supports both /repairs/:id/status and /repairs/:id
        if (endpoint.endsWith('/status')) {
            const statusName = body.status;
            const statusId = statusName === '维修中' ? 'PROCESSING' : statusName === '已完成' ? 'COMPLETED' : 'PENDING';
            return mockStore.update(STORAGE_KEYS.REPAIRS, id, {
                status_name: statusName,
                status_id: statusId,
                technician: body.technician,
            });
        }
        return mockStore.update(STORAGE_KEYS.REPAIRS, id, body);
    }

    if (endpoint.startsWith('/returns')) {
        const [path, query] = endpoint.split('?');
        if (path === '/returns') {
            if (method === 'GET') {
                const list = mockStore.get(STORAGE_KEYS.RETURNS);
                if (query) {
                    const params = new URLSearchParams(query);
                    const salesContractId = params.get('sales_contract_id');
                    if (salesContractId) {
                        const id = Number(salesContractId);
                        return list.filter((r: any) => Number(r.sales_contract_id) === id);
                    }
                }
                return list;
            }
            if (method === 'POST') return mockStore.add(STORAGE_KEYS.RETURNS, body);
        }
        if (path.startsWith('/returns/')) {
            const id = Number(path.split('/')[2]);
            const status = path.endsWith('/receive') ? 'RECEIVED' : path.endsWith('/cancel') ? 'CANCELLED' : 'COMPLETED';
            return mockStore.update(STORAGE_KEYS.RETURNS, id, { status, ...body });
        }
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
export class ApiError extends Error {
    constructor(message: string, public status: number, public code?: string) {
        super(message);
    }
}

async function request(endpoint: string, options: RequestInit = {}) {
    try {
        // Attempt Real Backend
        const res = await fetch(`${API_URL}${endpoint}`, { credentials: 'include', ...options });
        if (!res.ok) {
            // Handle backend errors (4xx, 5xx)
            const errText = await res.text();
            let errJson;
            try { errJson = JSON.parse(errText); } catch(e) {}

            // 会话失效：回到登录页；首次登录未改密：显示改密页
            if (res.status === 401 && !endpoint.startsWith('/auth/login')) {
                useStore.getState().setCurrentUser(null);
            }
            if (res.status === 403 && errJson?.code === 'PASSWORD_CHANGE_REQUIRED') {
                const user = useStore.getState().currentUser;
                if (user) useStore.getState().setCurrentUser({ ...user, must_change_password: true });
            }
            throw new ApiError(errJson?.error || `Server Error: ${res.status}`, res.status, errJson?.code);
        }
        return await res.json();
    } catch (e) {
        // Only fallback to mock if connection refused (fetch failed completely), 
        // NOT if server returned 409/500 explicitly.
        if (USE_MOCK_FALLBACK && e instanceof TypeError && e.message.includes('Failed to fetch')) {
             const method = options.method || 'GET';
             const body = options.body ? JSON.parse(options.body as string) : undefined;
             console.log(`[API] Backend unreachable. Using local mock for ${method} ${endpoint}`);
             return handleMockRequest(endpoint, method, body);
        }
        throw e; // Re-throw server errors
    }
}

async function mutate<T>(endpoint: string, options: RequestInit, refreshDomains: RefreshDomain[]): Promise<T> {
    const result = await request(endpoint, options) as T;
    notifyRefresh(refreshDomains);
    return result;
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

const json = (method: string, body?: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
    // Auth（S1）
    login: (mobile: string, password: string, client: 'PC' | 'MOBILE' = 'PC') =>
        request('/auth/login', json('POST', { mobile, password, client })) as Promise<{ user: CurrentUser }>,
    logout: () => request('/auth/logout', json('POST')) as Promise<{ success: boolean }>,
    getMe: () => request('/auth/me') as Promise<CurrentUser>,
    changePassword: (old_password: string, new_password: string) =>
        request('/auth/change-password', json('POST', { old_password, new_password })) as Promise<{ success: boolean }>,

    // Organization（S1）
    getDepartments: () => request('/departments') as Promise<Department[]>,
    createDepartment: (data: { name: string; parent_id: number; sort_order?: number }) =>
        mutate<Department>('/departments', json('POST', data), ['users']),
    updateDepartment: (id: number, data: { name: string; parent_id: number | null; sort_order?: number }) =>
        mutate<Department>(`/departments/${id}`, json('PUT', data), ['users']),
    deleteDepartment: (id: number) => mutate<{ success: boolean }>(`/departments/${id}`, json('DELETE'), ['users']),
    /** 选人列表：只含在职用户，可按角色或权限点过滤 */
    getUserOptions: (params: { q?: string; role?: string[]; permission?: string[]; department_id?: number } = {}) => {
        const qs = new URLSearchParams();
        if (params.q) qs.set('q', params.q);
        if (params.role?.length) qs.set('role', params.role.join(','));
        if (params.permission?.length) qs.set('permission', params.permission.join(','));
        if (params.department_id) qs.set('department_id', String(params.department_id));
        return request(`/users?${qs.toString()}`) as Promise<UserSummary[]>;
    },
    getUsers: (params: { q?: string; role?: string; permission?: string; department_id?: number; status?: string } = {}) => {
        const qs = new URLSearchParams();
        Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '' && v !== null) qs.set(k, String(v)); });
        return request(`/users?${qs.toString()}`) as Promise<UserDetail[]>;
    },
    createUser: (data: UserInput) =>
        mutate<{ user: UserDetail; initial_password: string }>('/users', json('POST', data), ['users']),
    updateUser: (id: number, data: UserInput) => mutate<UserDetail>(`/users/${id}`, json('PUT', data), ['users']),
    resetUserPassword: (id: number) => mutate<{ initial_password: string }>(`/users/${id}/reset-password`, json('POST'), ['users']),
    getHandoverPreview: (id: number) => request(`/users/${id}/handover-preview`) as Promise<HandoverPreview>,
    disableUser: (id: number, data: { task_receiver_id?: number | null; contract_receiver_id?: number | null; new_manager_id?: number | null; assignment_receiver_id?: number | null }) =>
        mutate<{ success: boolean }>(`/users/${id}/disable`, json('POST', data), ['users', 'contracts', 'warehouse', 'site', 'stocktake', 'confirm']),
    enableUser: (id: number) => mutate<UserDetail>(`/users/${id}/enable`, json('POST'), ['users']),
    getRoles: () => request('/roles') as Promise<Role[]>,
    getPermissions: () => request('/permissions') as Promise<PermissionDef[]>,
    createRole: (data: { code?: string; name: string; description?: string; default_scope?: DataScopeType; permissions: string[] }) =>
        mutate<Role>('/roles', json('POST', data), ['users']),
    updateRole: (code: string, data: { name: string; description?: string; default_scope?: DataScopeType; permissions: string[] }) =>
        mutate<Role>(`/roles/${code}`, json('PUT', data), ['users']),
    deleteRole: (code: string) => mutate<{ success: boolean }>(`/roles/${code}`, json('DELETE'), ['users']),
    getDelegations: (all = false) => request(`/delegations${all ? '?all=1' : ''}`) as Promise<Delegation[]>,
    createDelegation: (data: { user_id?: number; delegate_user_id: number; start_at: string; end_at: string; reason?: string }) =>
        mutate<Delegation>('/delegations', json('POST', data), ['users']),
    cancelDelegation: (id: number) => mutate<{ success: boolean }>(`/delegations/${id}/cancel`, json('POST'), ['users']),
    // Contract flow（S2）
    getFlowConfig: (type: 'PURCHASE' | 'SALES') =>
        request(`/contract-flows/config/${type}`) as Promise<{ contract_type: string; steps: FlowStepConfig[]; settings: { change_step_seqs: 'ALL' | number[]; stuck_returned_work_hours: number }; conditions: AutoConditionDef[]; date_fields: ContractDateField[] }>,
    saveFlowConfig: (type: 'PURCHASE' | 'SALES', steps: FlowStepConfig[], settings: { change_step_seqs: 'ALL' | number[]; stuck_returned_work_hours?: number }) =>
        mutate<any>(`/contract-flows/config/${type}`, json('PUT', { steps, settings }), ['contracts']),
    getWorkCalendar: () => request('/work-calendar') as Promise<WorkCalendarView>,
    saveWorkCalendar: (data: { segments: Array<[string, string]>; workdays: number[]; days?: Array<{ date: string; is_workday: boolean | null; remark?: string | null }> }) =>
        mutate<WorkCalendarView>('/work-calendar', json('PUT', data), ['contracts']),
    importWorkCalendar: (days: Array<{ date: string; is_workday: boolean | null; remark?: string | null }>) =>
        mutate<WorkCalendarView>('/work-calendar/import', json('POST', { days }), ['contracts']),
    getContractFlow: (type: FlowContractType, id: number) => request(`/contracts/${type}/${id}/flow`) as Promise<FlowAxis>,
    previewContractFlow: (type: FlowContractType, id: number) => request(`/contracts/${type}/${id}/flow/preview`, json('POST', {})) as Promise<FlowPreview>,
    submitContractFlow: (type: FlowContractType, id: number, urgent: boolean) =>
        mutate<FlowAxis>(`/contracts/${type}/${id}/flow/submit`, json('POST', { urgent }), ['contracts', 'stats']),
    withdrawContractFlow: (type: FlowContractType, id: number) => mutate<FlowAxis>(`/contracts/${type}/${id}/flow/withdraw`, json('POST', {}), ['contracts']),
    urgeContractFlow: (type: FlowContractType, id: number) => mutate<FlowAxis>(`/contracts/${type}/${id}/flow/urge`, json('POST', {}), ['contracts']),
    offlineApproval: (type: FlowContractType, id: number, data: { task_id: number; approver_name: string; approved_date: string; comment?: string }) =>
        mutate<FlowAxis>(`/contracts/${type}/${id}/flow/offline-approval`, json('POST', data), ['contracts']),
    interveneContractFlow: (type: FlowContractType, id: number, data: { action: 'REASSIGN' | 'SKIP' | 'RETURN'; task_id: number; to_user_id?: number; to_seq?: number; reason: string }) =>
        mutate<FlowAxis>(`/contracts/${type}/${id}/flow/intervene`, json('POST', data), ['contracts']),
    requestRevokeApproval: (type: FlowContractType, id: number, reason: string) =>
        mutate<FlowAxis>(`/contracts/${type}/${id}/revoke-approval`, json('POST', { reason }), ['contracts']),
    requestTerminate: (type: FlowContractType, id: number, reason: string) =>
        mutate<any>(`/${type}-contracts/${id}/change`, json('POST', { kind: 'TERMINATE', reason }), ['contracts']),
    withdrawChangeRequest: (crId: number) => mutate<FlowAxis>(`/change-requests/${crId}/withdraw`, json('POST', {}), ['contracts']),
    addFollowup: (type: FlowContractType, id: number, data: { content: string; next_action_at?: string | null }) =>
        mutate<FlowAxis>(`/contracts/${type}/${id}/followups`, json('POST', data), ['contracts']),
    doneFollowup: (followupId: number) => mutate<FlowAxis>(`/followups/${followupId}/done`, json('POST', {}), ['contracts']),
    flowTaskAction: (taskId: number, action: 'approve' | 'return' | 'reject' | 'comment' | 'complete' | 'manual-confirm' | 'transfer' | 'resubmit-step', body: Record<string, unknown> = {}) =>
        mutate<FlowAxis>(`/flow-tasks/${taskId}/${action}`, json('POST', body), ['contracts', 'inventory', 'stats']),
    getMyFlowTasks: (box: 'pending' | 'done' = 'pending') =>
        request(`/flow-tasks?box=${box}`) as Promise<{ items: MyTaskItem[]; overdue?: number; warn?: number }>,
    // 我的待办（WP6）：合同、确认、调拨、盘点、计划、异常、维修、SPD 等汇总（已排序，已超时在前）
    getMyTodos: () =>
        request('/my-todos') as Promise<{ items: TodoItem[]; total: number; overdue: number; by_type: Partial<Record<TodoType, { count: number; overdue: number }>> }>,
    getContractTracking: (params: { box?: 'mine' | 'handling' | 'all'; type?: 'purchase' | 'sales'; stuck?: boolean } = {}) => {
        const qs = new URLSearchParams();
        if (params.box) qs.set('box', params.box);
        if (params.type) qs.set('type', params.type);
        if (params.stuck) qs.set('stuck', '1');
        return request(`/contract-tracking?${qs.toString()}`) as Promise<ContractTrackingRow[]>;
    },
    getTrackingBoard: () => request('/contract-tracking/board') as Promise<TrackingBoard>,
    uploadAttachment: (data: { entity_type: string; entity_id: number; kind: string; file_name: string; data_base64: string; remark?: string }) =>
        request('/attachments', json('POST', data)) as Promise<{ id: number; file_name: string; kind: string }>,
    attachmentUrl: (id: number) => `${API_URL}/attachments/${id}/download`,
    // 附件（S3）：multipart 上传
    listAttachments: (entityType: string, entityId: number) =>
        request(`/attachments?entity_type=${entityType}&entity_id=${entityId}`) as Promise<AttachmentItem[]>,
    uploadAttachmentFile: (data: { entity_type: string; entity_id: number; kind: string; file: Blob; file_name: string; remark?: string }) => {
        const form = new FormData();
        form.append('entity_type', data.entity_type);
        form.append('entity_id', String(data.entity_id));
        form.append('kind', data.kind);
        if (data.remark) form.append('remark', data.remark);
        form.append('file', data.file, data.file_name);
        return mutate<AttachmentItem>('/attachments', { method: 'POST', body: form }, ['contracts']);
    },
    deleteAttachment: (id: number) => mutate<{ success: boolean }>(`/attachments/${id}`, json('DELETE'), ['contracts']),
    // 款项（S3）
    getPaymentTermPresets: (type: FlowContractType) => request(`/payment-term-presets/${type}`) as Promise<PaymentTermPresets>,
    getPaymentTerms: (type: FlowContractType, id: number) => request(`/contracts/${type}/${id}/payment-terms`) as Promise<PaymentTermsView>,
    savePaymentTerms: (type: FlowContractType, id: number, terms: PaymentTermDraft[]) =>
        mutate<PaymentTermsView>(`/contracts/${type}/${id}/payment-terms`, json('PUT', { terms }), ['contracts']),
    // 冲销、红冲、收款确认（S3）
    reverseFinanceRecord: (kind: 'payments' | 'receipts' | 'invoices', id: number, data: { reason: string; red_invoice_no?: string; date?: string }) =>
        mutate<{ success: boolean; reversal_id: number }>(`/finance/${kind}/${id}/reverse`, json('POST', data), ['contracts', 'stats']),
    confirmReceipt: (id: number, action: 'CONFIRM' | 'RETURN', comment?: string) =>
        mutate<{ success: boolean }>(`/finance/receipts/${id}/confirm`, json('POST', { action, comment }), ['contracts', 'stats']),
    getReceiptRequiresConfirm: () => request('/system-settings/receipt-requires-confirm') as Promise<{ value: boolean }>,
    setReceiptRequiresConfirm: (value: boolean) =>
        mutate<{ value: boolean }>('/system-settings/receipt-requires-confirm', json('PUT', { value }), ['contracts']),
    // 出入库冲红（S3）
    getStockReverseCheck: (docId: number) => request(`/stock-documents/${docId}/reverse-check`) as Promise<StockReverseCheck>,
    /** 序列号冲红传 serial_numbers；数量行（S5 通用冲红）传 quantities：{ 单据行 id: 数量 } */
    reverseStockDocument: (docId: number, data: { serial_numbers?: string[]; quantities?: Record<number, number>; reason: string }) =>
        mutate<{ success: boolean; reversal_doc_no: string; count: number }>(`/stock-documents/${docId}/reverse`, json('POST', data), ['contracts', 'inventory', 'devices', 'stockDocuments', 'stats', 'warehouse', 'stocktake']),
    transferContractOwner: (type: 'purchase' | 'sales', id: number, owner_id: number, reason?: string) =>
        mutate<{ success: boolean; owner_id: number; owner_name: string }>(
            `/${type}-contracts/${id}/owner`, json('PUT', { owner_id, reason }), ['contracts']
        ),

    // Companies
    getCompanies: () => request('/companies'),
    // 创建合作伙伴 - Requirements: 2.1, 2.3
    // 当 type_code='TERMINAL_CUSTOMER' 时，需要传递 linked_customer_ids 和 primary_customer_id
    createCompany: (data: CompanyInput) => request('/companies', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    // 更新合作伙伴 - Requirements: 2.1, 2.3
    // 当 type_code='TERMINAL_CUSTOMER' 时，需要传递 linked_customer_ids 和 primary_customer_id
    updateCompany: (id: number, data: CompanyInput) => request(`/companies/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    deleteCompany: (id: number) => request(`/companies/${id}`, { method: 'DELETE' }),

    // Terminal customers
    getTerminalCustomers: (companyId: number) =>
        request(`/companies/${companyId}/terminal-customers`) as Promise<TerminalCustomer[]>,
    createTerminalCustomer: (companyId: number, data: Partial<TerminalCustomer> & { name: string }) =>
        request(`/companies/${companyId}/terminal-customers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        }) as Promise<{ id: number }>,
    updateTerminalCustomer: (companyId: number, terminalId: number, data: Partial<TerminalCustomer>) =>
        request(`/companies/${companyId}/terminal-customers/${terminalId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        }) as Promise<{ success: boolean }>,
    // 还关联其他客户时只解除本客户的关联（deleted=false）；否则连医院一起删除（deleted=true）
    deleteTerminalCustomer: (companyId: number, terminalId: number) =>
        request(`/companies/${companyId}/terminal-customers/${terminalId}`, { method: 'DELETE' }) as Promise<{ success: boolean; deleted?: boolean }>,
    
    // 客户关联终端客户 API - Requirements: 5.3, 5.4
    // 获取所有终端客户列表（用于关联选择器）
    getAllTerminalCustomers: () =>
        request('/terminal-customers') as Promise<TerminalCustomer[]>,
    // 终端客户业务统计 - Requirements: 7.1, 7.2, 7.3, 7.4
    getTerminalCustomerStats: (terminalCustomerId: number) =>
        request(`/terminal-customers/${terminalCustomerId}/stats`) as Promise<TerminalCustomerStats>,
    // 关联终端客户到客户
    linkTerminalCustomer: (customerId: number, terminalCustomerId: number) =>
        request(`/customers/${customerId}/link-terminal-customer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ terminal_customer_id: terminalCustomerId }),
        }) as Promise<{ success: boolean; is_primary: boolean }>,
    // 解除客户与终端客户的关联
    unlinkTerminalCustomer: (customerId: number, terminalCustomerId: number) =>
        request(`/customers/${customerId}/unlink-terminal-customer/${terminalCustomerId}`, {
            method: 'DELETE',
        }) as Promise<{ success: boolean }>,

    // Products
    getProducts: () => request('/products'),
    createProduct: (data: any) => request('/products', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    updateProduct: (id: number, data: any) => request(`/products/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    deleteProduct: (id: number) => request(`/products/${id}`, { method: 'DELETE' }),

    // Purchase Contracts
    getPurchaseContracts: () => request('/purchase-contracts'),
    createPurchaseContract: (data: PurchaseContractCreateInput) =>
        mutate<{ id: number }>('/purchase-contracts', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    updatePurchaseContract: (id: number, data: PurchaseContractUpdateInput) =>
        mutate<{ success: boolean }>(`/purchase-contracts/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    changePurchaseContract: (id: number, data: PurchaseContractChangeInput) =>
        mutate<{ success: boolean; audit_status: string; change_request: { id: number; change_no: string; status: string; apply_error: string | null } }>(`/purchase-contracts/${id}/change`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    getPurchaseContractVersions: (id: number) =>
        request(`/purchase-contracts/${id}/versions`) as Promise<ContractVersion[]>,
    /** S5：返回 inspection=true 表示“到货需验收”已开启，本次入库进入待检区 */
    purchaseContractInbound: (id: number, data: PurchaseInboundInput) =>
        mutate<StockOperationResult & { doc_no?: string; inspection?: boolean }>(`/purchase-contracts/${id}/inbound`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'inventory', 'devices', 'stockDocuments', 'stats', 'warehouse']),
    getContractLogs: (id: number) => request(`/contract-logs/${id}`),

    // Sales Contracts
    getSalesContracts: () => request('/sales-contracts'),
    createSalesContract: (data: SalesContractCreateInput) =>
        mutate<{ id: number }>('/sales-contracts', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    updateSalesContract: (id: number, data: SalesContractUpdateInput) =>
        mutate<{ success: boolean }>(`/sales-contracts/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    changeSalesContract: (id: number, data: SalesContractChangeInput) =>
        mutate<{ success: boolean; audit_status: string; change_request: { id: number; change_no: string; status: string; apply_error: string | null } }>(`/sales-contracts/${id}/change`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'stats']),
    getSalesContractVersions: (id: number) =>
        request(`/sales-contracts/${id}/versions`) as Promise<ContractVersion[]>,
    salesContractOutbound: (id: number, data: SalesOutboundInput) =>
        mutate<StockOperationResult & { doc_no?: string }>(`/sales-contracts/${id}/outbound`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['contracts', 'inventory', 'devices', 'stockDocuments', 'stats', 'warehouse']),
    /** 待入库 / 待出库的合同（已审核、流程未终止、还有未执行完的明细）与各行剩余数量（整单入库 / 出库选合同用） */
    getContractStockTasks: (direction: 'IN' | 'OUT') =>
        request(`/mobile/stock-tasks?direction=${direction}`) as Promise<{ direction: 'IN' | 'OUT'; contracts: ContractStockTask[] }>,
    /** 整单入库 / 出库（WP4）：一次提交合同的多行，没有填写的行跳过；任一行不通过整单不写 */
    purchaseContractInboundBatch: (id: number, data: StockExecBatchInput) =>
        mutate<StockExecBatchResult & { inspection: boolean }>(`/purchase-contracts/${id}/inbound-batch`, json('POST', data), ['contracts', 'inventory', 'devices', 'stockDocuments', 'stats', 'warehouse']),
    salesContractOutboundBatch: (id: number, data: StockExecBatchInput) =>
        mutate<StockExecBatchResult>(`/sales-contracts/${id}/outbound-batch`, json('POST', data), ['contracts', 'inventory', 'devices', 'stockDocuments', 'stats', 'warehouse']),
    
    // Devices
    /**
     * 设备列表；设备选择（WP4）可加：warehouse_id、bin_id（0 = 不分库位）、available 所在仓库计入可用、
     * unreserved 未被预留（for_contract_id 合同自己的预留不算）、order='fifo' 按入库先后
     */
    getDevices: (params?: {
        page?: number, limit?: number, q?: string, status?: string, product_model_id?: number,
        warehouse_id?: number | null, bin_id?: number | null, available?: boolean, unreserved?: boolean, for_contract_id?: number | null, order?: 'fifo',
    }) => {
        const qs = new URLSearchParams();
        if(params?.page) qs.append('page', params.page.toString());
        if(params?.limit) qs.append('limit', params.limit.toString());
        if(params?.q) qs.append('q', params.q);
        if(params?.status) qs.append('status', params.status);
        if(params?.product_model_id) qs.append('product_model_id', params.product_model_id.toString());
        if(params?.warehouse_id) qs.append('warehouse_id', String(params.warehouse_id));
        if(params?.bin_id != null) qs.append('bin_id', String(params.bin_id));
        if(params?.available) qs.append('available', '1');
        if(params?.unreserved) qs.append('unreserved', '1');
        if(params?.for_contract_id) qs.append('for_contract_id', String(params.for_contract_id));
        if(params?.order) qs.append('order', params.order);
        return request(`/devices?${qs.toString()}`) as Promise<PaginatedResponse<Device>>;
    },
    /** 序列号查询（WP4）：每个 SN 的物料、状态、位置、预留与按场景的判断；只读 */
    lookupDevices: (serial_numbers: string[], context: SerialLookupContext) =>
        request('/devices/lookup', json('POST', { serial_numbers, context })) as Promise<{ context: SerialLookupContext; results: SerialLookupRow[] }>,
    updateDevice: (id: number, data: any) => request(`/devices/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }),
    getDeviceHistory: (sn: string) => request(`/device-history/${sn}`),
    
    // Inventory & Stats
    getInventory: () => request('/inventory'),
    getMovements: () => request('/movements'),

    // Customer + terminal customer inventory
    getCustomerTerminalConsumableInventory: (params: { companyId: number; terminalCustomerId: number; productModelId?: number }) => {
        const qs = new URLSearchParams();
        qs.append('companyId', String(params.companyId));
        qs.append('terminalCustomerId', String(params.terminalCustomerId));
        if (params.productModelId) qs.append('productModelId', String(params.productModelId));
        return request(`/customer-terminal-consumables/inventory?${qs.toString()}`) as Promise<any[]>;
    },
    getCustomerTerminalConsumableMovements: (params: { companyId: number; terminalCustomerId: number; productModelId?: number; from?: string; to?: string }) => {
        const qs = new URLSearchParams();
        qs.append('companyId', String(params.companyId));
        qs.append('terminalCustomerId', String(params.terminalCustomerId));
        if (params.productModelId) qs.append('productModelId', String(params.productModelId));
        if (params.from) qs.append('from', params.from);
        if (params.to) qs.append('to', params.to);
        return request(`/customer-terminal-consumables/movements?${qs.toString()}`) as Promise<any[]>;
    },
    getCustomerTerminalWarrantyStatus: (params: { companyId: number; terminalCustomerId: number }) => {
        const qs = new URLSearchParams();
        qs.append('companyId', String(params.companyId));
        qs.append('terminalCustomerId', String(params.terminalCustomerId));
        return request(`/customer-terminal-warranty/status?${qs.toString()}`) as Promise<{ today: string; data: any[] }>;
    },
    getStats: () => request('/stats'),
    getStockDocuments: (contractId: number, contractType: 'PURCHASE' | 'SALES') => {
        const qs = new URLSearchParams();
        qs.append('contractId', contractId.toString());
        qs.append('contractType', contractType);
        return request(`/stock-documents?${qs.toString()}`) as Promise<StockDocument[]>;
    },
    // 全局查询出入库单据（支持方向/业务类型筛选）
    getStockDocumentsByFilters: (filters: {
        contractId?: number;
        contractType?: 'PURCHASE' | 'SALES';
        direction?: 'IN' | 'OUT';
        businessType?: string;
        companyId?: number;
        terminalCustomerId?: number;
    }) => {
        const qs = new URLSearchParams();
        if (filters.contractId) qs.append('contractId', filters.contractId.toString());
        if (filters.contractType) qs.append('contractType', filters.contractType);
        if (filters.companyId) qs.append('companyId', String(filters.companyId));
        if (filters.terminalCustomerId) qs.append('terminalCustomerId', String(filters.terminalCustomerId));
        if (filters.direction) qs.append('direction', filters.direction);
        if (filters.businessType) qs.append('businessType', filters.businessType);
        const queryString = qs.toString();
        return request(`/stock-documents${queryString ? '?' + queryString : ''}`) as Promise<StockDocument[]>;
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
    updateRepairStatus: (id: number, status: string, technician?: string, reason?: string) => request(`/repairs/${id}/status`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ status, technician, reason }) }),
    // 维修工单重新打开（S4：原因必填）
    reopenRepair: (id: number, reason: string, backToFactory?: boolean) => mutate<any>(`/repairs/${id}/reopen`, json('POST', { reason, back_to_factory: backToFactory }), ['devices', 'site']),
    // 设备标签（S4）：返回可打印的 HTML
    printDeviceLabels: (data: { device_ids?: number[]; serial_numbers?: string[]; layout?: 'LABEL' | 'A4' }) =>
        request('/device-labels', json('POST', data)) as Promise<{ count: number; html: string }>,
    // 提醒规则与通知设置（S4）
    getReminderRules: () => request('/reminder-rules') as Promise<{ rules: any[]; channels: Array<{ channel: string; configured: boolean; failed_7d: number }>; settings: { after_sales_phone: string } }>,
    updateReminderRule: (code: string, data: Record<string, unknown>) => request(`/reminder-rules/${code}`, json('PUT', data)),
    updateNotifySettings: (data: { after_sales_phone?: string }) => request('/notify-settings', json('PUT', data)),
    unbindUserWechat: (userId: number) => mutate<{ success: boolean }>('/wechat/unbind', json('POST', { user_id: userId }), ['users']),
    
    getReturnOrders: () => request('/returns'),
    getReturnOrdersBySalesContract: (salesContractId: number) =>
        request(`/returns?sales_contract_id=${salesContractId}`) as Promise<ReturnOrder[]>,
    createReturnOrder: (data: any) => mutate('/returns', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['returns', 'devices', 'inventory', 'contracts', 'stats']),
    processReturn: (id: number, data: any) => mutate<ReturnProcessResult>(`/returns/${id}/process`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['returns', 'devices', 'inventory', 'contracts', 'stats', 'stockDocuments', 'warehouse', 'confirm', 'site']),
    /** 退货收货：经库存账进待检区；warehouse_id 为检验合格后放入的仓库（不填取设备原仓库） */
    receiveReturn: (id: number, data: { warehouse_id?: number | null; remarks?: string }) =>
        mutate<ReturnOrder>(`/returns/${id}/receive`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['returns', 'devices', 'inventory', 'stats', 'stockDocuments', 'warehouse', 'site']),
    /** 取消待收货的退货申请 */
    cancelReturn: (id: number, reason: string) =>
        mutate<ReturnOrder>(`/returns/${id}/cancel`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ reason }) }, ['returns', 'stats']),
    
    getLoanOrders: () => request('/loans'),
    createLoanOrder: (data: any) => mutate('/loans', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }, ['loanContracts', 'devices', 'inventory', 'stats']),
    closeLoanOrder: (id: number) => mutate(`/loans/${id}/close`, { method: 'PUT' }, ['loanContracts', 'devices', 'inventory', 'stats']),
    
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
        mutate<ContractLineCreateResult>(`/purchase-contracts/${contractId}/lines`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),
    updatePurchaseContractLine: (contractId: number, lineId: number, data: ContractLineUpdateInput) => 
        mutate<ContractLineUpdateResult>(`/purchase-contracts/${contractId}/lines/${lineId}`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),
    deletePurchaseContractLine: (contractId: number, lineId: number) => 
        mutate<{ success: boolean }>(`/purchase-contracts/${contractId}/lines/${lineId}`, { method: 'DELETE' }, ['contracts', 'stats']),

    // 销售合同明细行
    getSalesContractLines: (contractId: number) => 
        request(`/sales-contracts/${contractId}/lines`) as Promise<SalesContractLine[]>,
    createSalesContractLine: (contractId: number, data: ContractLineCreateInput) => 
        mutate<ContractLineCreateResult>(`/sales-contracts/${contractId}/lines`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),
    updateSalesContractLine: (contractId: number, lineId: number, data: ContractLineUpdateInput) => 
        mutate<ContractLineUpdateResult>(`/sales-contracts/${contractId}/lines/${lineId}`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),
    deleteSalesContractLine: (contractId: number, lineId: number) => 
        mutate<{ success: boolean }>(`/sales-contracts/${contractId}/lines/${lineId}`, { method: 'DELETE' }, ['contracts', 'stats']),

    // ============================================
    // 付款/收款记录 API
    // Requirements: 2.1, 2.2, 4.1, 4.2
    // ============================================
    
    // 付款记录（采购合同）
    getPaymentRecords: (contractId: number) => 
        request(`/purchase-contracts/${contractId}/payments`) as Promise<PaymentRecord[]>,
    createPaymentRecord: (contractId: number, data: PaymentCreateInput) => 
        mutate<PaymentCreateResult>(`/purchase-contracts/${contractId}/payments`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),

    // 收款记录（销售合同）
    getReceiptRecords: (contractId: number) => 
        request(`/sales-contracts/${contractId}/receipts`) as Promise<ReceiptRecord[]>,
    createReceiptRecord: (contractId: number, data: ReceiptCreateInput) => 
        mutate<ReceiptCreateResult>(`/sales-contracts/${contractId}/receipts`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),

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
        mutate<InvoiceCreateResult>(`/contracts/${contractId}/invoices`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['contracts', 'stats']),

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

    // ============================================
    // 出借合同 API
    // Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 6.1
    // ============================================
    
    // 获取出借合同列表
    getLoanContracts: () => 
        request('/loan-contracts') as Promise<LoanContract[]>,
    
    // 创建出借合同
    createLoanContract: (data: {
        customer_id: number;
        terminal_customer_id: number;
        start_date: string;
        end_date: string;
        deposit_amount?: number;
        terms?: string;
        remarks?: string;
        custom_fields?: Record<string, any>;
    }) => 
        mutate<{ id: number; contract_no: string }>('/loan-contracts', { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['loanContracts', 'stats']),
    
    // 获取出借合同详情（含关联借出单）
    getLoanContractDetail: (id: number) => 
        request(`/loan-contracts/${id}`) as Promise<LoanContract & { loan_orders: LoanOrder[] }>,
    
    // 更新出借合同状态
    updateLoanContractStatus: (id: number, status: LoanContractStatus) => 
        mutate<{ success: boolean }>(`/loan-contracts/${id}/status`, { 
            method: 'PUT', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify({ status }) 
        }, ['loanContracts', 'stats']),
    
    // 记录押金收取/退还
    recordDeposit: (contractId: number, data: {
        type: DepositRecordType;
        amount: number;
        payment_method: string;
        remarks?: string;
    }) => 
        mutate<{ id: number }>(`/loan-contracts/${contractId}/deposit`, { 
            method: 'POST', 
            headers: {'Content-Type': 'application/json'}, 
            body: JSON.stringify(data) 
        }, ['loanContracts', 'stats']),
    
    // 获取押金记录列表
    getDepositRecords: (contractId: number) => 
        request(`/loan-contracts/${contractId}/deposits`) as Promise<DepositRecord[]>,

    // ============================================
    // 退货合同关联 API
    // Requirements: 1.1, 1.2
    // ============================================
    
    // 获取客户的销售合同列表（用于退货关联）
    getCustomerSalesContracts: (customerId: number) => 
        request(`/customers/${customerId}/sales-contracts`) as Promise<SalesContract[]>,
    
    // 获取销售合同明细行（用于退货关联）
    // 注意：此方法与 getSalesContractLines 功能相同，但语义更明确用于退货场景
    getContractLinesForReturn: (contractId: number) => 
        request(`/sales-contracts/${contractId}/lines`) as Promise<SalesContractLine[]>,

    // ============================================
    // 仓储作业（S5）
    // ============================================
    // 仓库与库位
    getWarehouses: (all = false) => request(`/warehouses${all ? '?all=1' : ''}`) as Promise<Warehouse[]>,
    getWarehouse: (id: number) => request(`/warehouses/${id}`) as Promise<WarehouseDetail>,
    createWarehouse: (data: WarehouseInput) => mutate<WarehouseDetail>('/warehouses', json('POST', data), ['warehouse', 'inventory']),
    updateWarehouse: (id: number, data: WarehouseInput) => mutate<WarehouseDetail>(`/warehouses/${id}`, json('PUT', data), ['warehouse', 'inventory']),
    addWarehouseBin: (id: number, data: { code?: string; remark?: string }) => mutate<WarehouseDetail>(`/warehouses/${id}/bins`, json('POST', data), ['warehouse']),
    updateWarehouseBin: (id: number, binId: number, data: { remark?: string; status?: 'ACTIVE' | 'DISABLED' }) =>
        mutate<WarehouseDetail>(`/warehouses/${id}/bins/${binId}`, json('PUT', data), ['warehouse']),
    getBinLabels: (id: number) => request(`/warehouses/${id}/bin-labels`) as Promise<BinLabels>,

    // 库存查看、产品库存设置
    getStockSummary: (params: { q?: string; warehouse_id?: number | null; product_id?: number | null } = {}) =>
        request(`/stock/summary${toQuery(params)}`) as Promise<StockSummary>,
    getStockSerials: (params: { product_id?: number | null; warehouse_id?: number | null }) =>
        request(`/stock/serials${toQuery(params)}`) as Promise<StockSerialRow[]>,
    updateProductStockSettings: (id: number, data: StockSettingsInput) => mutate<any>(`/products/${id}/stock-settings`, json('PUT', data), ['inventory']),
    /** 移库：同一仓库内换库位，一步完成 */
    moveStockBins: (data: BinMoveInput) =>
        mutate<{ success: boolean; doc_no: string; doc_id: number; count: number }>('/stock/bin-moves', json('POST', data), ['warehouse', 'inventory', 'devices', 'stockDocuments']),

    // 到货验收
    /** 库位管理开关（默认不启用：库存只分仓库）；界面请用 hooks/useBinManagement 读取（只请求一次） */
    getBinManagement: () => request('/system-settings/bin-management') as Promise<BinManagementSetting>,
    setBinManagement: (enabled: boolean) => mutate<BinManagementSetting>('/system-settings/bin-management', json('PUT', { enabled }), ['warehouse', 'inventory', 'stocktake']),
    /** 功能区管理开关（默认不启用：只展示常规仓与现场备件仓）；界面请用 hooks/useZoneManagement 读取 */
    getZoneManagement: () => request('/system-settings/zone-management') as Promise<ZoneManagementSetting>,
    setZoneManagement: (enabled: boolean) => mutate<ZoneManagementSetting>('/system-settings/zone-management', json('PUT', { enabled }), ['warehouse', 'inventory', 'stocktake']),
    getArrivalInspectionSetting: () => request('/system-settings/arrival-inspection') as Promise<{ enabled: boolean; check_items: Array<{ code: string; label: string }> }>,
    setArrivalInspection: (enabled: boolean) => mutate<{ enabled: boolean }>('/system-settings/arrival-inspection', json('PUT', { enabled }), ['warehouse']),
    getInspections: (status: 'PENDING' | 'FAIL' | 'ALL' = 'PENDING') => request(`/inspections?status=${status}`) as Promise<InspectionLine[]>,
    recordInspection: (arrivalDocId: number, results: InspectionResultInput[]) =>
        mutate<{ success: boolean; doc_nos: string[] }>(`/inspections/${arrivalDocId}/results`, json('POST', { results }), ['warehouse', 'inventory', 'devices', 'contracts']),
    inspectionReturnSupplier: (lineId: number, reason: string) =>
        mutate<{ success: boolean; doc_no: string }>(`/inspections/${lineId}/return-supplier`, json('POST', { reason }), ['warehouse', 'inventory', 'devices', 'contracts']),
    inspectionConcession: (lineId: number, data: { reason: string; target_warehouse_id?: number | null; target_bin_id?: number | null }) =>
        mutate<{ success: boolean; confirm: ConfirmFlowView | null }>(`/inspections/${lineId}/concession`, json('POST', data), ['warehouse', 'confirm']),

    // 预留
    getReservations: (contractId: number) => request(`/sales-contracts/${contractId}/reservations`) as Promise<ReservationsView>,
    createReservation: (contractId: number, data: ReservationCreateInput) =>
        mutate<ReservationsView>(`/sales-contracts/${contractId}/reservations`, json('POST', data), ['contracts', 'inventory']),
    releaseReservation: (id: number, reason: string) => mutate<ReservationsView>(`/reservations/${id}/release`, json('POST', { reason }), ['contracts', 'inventory']),

    // 调拨
    getTransfers: (params: { status?: string; mine?: boolean } = {}) =>
        request(`/transfers${toQuery({ status: params.status, mine: params.mine ? 1 : undefined })}`) as Promise<TransferOrder[]>,
    getTransfer: (id: number) => request(`/transfers/${id}`) as Promise<TransferOrder>,
    createTransfer: (data: TransferCreateInput) => mutate<TransferOrder>('/transfers', json('POST', data), ['warehouse', 'inventory']),
    sendTransfer: (id: number) => mutate<TransferOrder>(`/transfers/${id}/send`, json('POST', {}), ['warehouse', 'inventory']),
    cancelTransfer: (id: number, reason: string) => mutate<TransferOrder>(`/transfers/${id}/cancel`, json('POST', { reason }), ['warehouse']),
    receiveTransfer: (id: number, data: TransferReceiveInput) => mutate<TransferOrder>(`/transfers/${id}/receive`, json('POST', data), ['warehouse', 'inventory', 'devices']),
    reassignTransferReceiver: (id: number, to_user_id: number, reason: string) =>
        mutate<TransferOrder>(`/transfers/${id}/reassign-receiver`, json('POST', { to_user_id, reason }), ['warehouse']),
    /** 签收后发现问题：生成反向调拨草稿 */
    reverseTransfer: (id: number, reason: string) => mutate<TransferOrder>(`/transfers/${id}/reverse`, json('POST', { reason }), ['warehouse']),

    // 领用、退料、旧件
    getMaterialIssues: (params: { repair_ticket_id?: number | null; mine?: boolean } = {}) =>
        request(`/material-issues${toQuery({ repair_ticket_id: params.repair_ticket_id, mine: params.mine ? 1 : undefined })}`) as Promise<MaterialIssue[]>,
    getMaterialIssue: (id: number) => request(`/material-issues/${id}`) as Promise<MaterialIssue>,
    getDefaultIssueWarehouse: (repairTicketId?: number | null) =>
        request(`/material-issues/default-warehouse${toQuery({ repair_ticket_id: repairTicketId })}`) as Promise<Warehouse>,
    createMaterialIssue: (data: MaterialIssueCreateInput) => mutate<MaterialIssue>('/material-issues', json('POST', data), ['warehouse', 'inventory', 'devices']),
    returnMaterialIssue: (id: number, lines: Array<{ id: number; quantity?: number }>) =>
        mutate<MaterialIssue>(`/material-issues/${id}/return`, json('POST', { lines }), ['warehouse', 'inventory', 'devices']),
    returnOldParts: (id: number, lines: Array<{ id: number; old_part_sn?: string }>) =>
        mutate<MaterialIssue>(`/material-issues/${id}/old-parts`, json('POST', { lines }), ['warehouse', 'inventory', 'devices']),

    // 报废
    getScrapOrders: (status?: string) => request(`/scrap-orders${toQuery({ status })}`) as Promise<ScrapOrder[]>,
    getScrapOrder: (id: number) => request(`/scrap-orders/${id}`) as Promise<ScrapOrder>,
    createScrapOrder: (data: ScrapInput) => mutate<ScrapOrder>('/scrap-orders', json('POST', data), ['warehouse', 'confirm']),
    updateScrapOrder: (id: number, data: Partial<ScrapInput>) => mutate<ScrapOrder>(`/scrap-orders/${id}`, json('PUT', data), ['warehouse']),
    submitScrapOrder: (id: number) => mutate<ScrapOrder>(`/scrap-orders/${id}/submit`, json('POST', {}), ['warehouse', 'confirm']),
    withdrawScrapOrder: (id: number) => mutate<ScrapOrder>(`/scrap-orders/${id}/withdraw`, json('POST', {}), ['warehouse', 'confirm']),
    cancelScrapOrder: (id: number, reason: string) => mutate<ScrapOrder>(`/scrap-orders/${id}/cancel`, json('POST', { reason }), ['warehouse']),
    executeScrapOrder: (id: number) => mutate<ScrapOrder>(`/scrap-orders/${id}/execute`, json('POST', {}), ['warehouse', 'inventory', 'devices']),
    scrapDisposal: (id: number, data: { disposal_mode: string; disposal_date?: string; note?: string }) =>
        mutate<ScrapOrder>(`/scrap-orders/${id}/disposal`, json('POST', data), ['warehouse']),
    downloadScrapExport: (id: number) => downloadFile(`/scrap-orders/${id}/export`, `报废情况说明附表-${id}.csv`),

    // 确认环节
    getConfirmConfigs: () => request('/confirm-configs') as Promise<ConfirmConfigs>,
    saveConfirmConfig: (bizType: ConfirmBizType, steps: ConfirmStepConfig[]) =>
        mutate<ConfirmStepConfig[]>(`/confirm-configs/${bizType}`, json('PUT', { steps }), ['confirm']),
    getConfirmTasks: (box: 'pending' | 'done' = 'pending') => request(`/confirm-tasks?box=${box}`) as Promise<MyConfirmTask[]>,
    getConfirmTask: (id: number) => request(`/confirm-tasks/${id}`) as Promise<ConfirmTaskDetail>,
    getConfirmFlow: (bizType: ConfirmBizType, bizId: number) => request(`/confirm-flows/${bizType}/${bizId}`) as Promise<ConfirmFlowView | null>,
    confirmTaskAction: (id: number, action: 'approve' | 'return' | 'reject', comment?: string) =>
        mutate<{ success: boolean }>(`/confirm-tasks/${id}/${action}`, json('POST', { comment }), ['confirm', 'warehouse', 'stocktake', 'inventory', 'devices']),
    transferConfirmTask: (id: number, to_user_id: number, reason: string) =>
        mutate<{ success: boolean }>(`/confirm-tasks/${id}/transfer`, json('POST', { to_user_id, reason }), ['confirm']),
    interveneConfirmTask: (id: number, data: { action: 'REASSIGN' | 'SKIP'; to_user_id?: number; reason: string }) =>
        mutate<{ success: boolean }>(`/confirm-tasks/${id}/intervene`, json('POST', data), ['confirm', 'warehouse', 'stocktake', 'inventory']),

    // 盘点
    getStocktakeSchedules: () => request('/stocktake-schedules') as Promise<StocktakeSchedule[]>,
    createStocktakeSchedule: (data: StocktakeScheduleInput) => mutate<StocktakeSchedule>('/stocktake-schedules', json('POST', data), ['stocktake']),
    updateStocktakeSchedule: (id: number, data: StocktakeScheduleInput) => mutate<StocktakeSchedule>(`/stocktake-schedules/${id}`, json('PUT', data), ['stocktake']),
    getStocktakes: (params: { status?: string; mine?: boolean } = {}) =>
        request(`/stocktakes${toQuery({ status: params.status, mine: params.mine ? 1 : undefined })}`) as Promise<StocktakeListItem[]>,
    getStocktake: (id: number) => request(`/stocktakes/${id}`) as Promise<StocktakeDetail>,
    createStocktake: (data: StocktakeCreateInput) => mutate<StocktakeDetail>('/stocktakes', json('POST', data), ['stocktake']),
    startStocktake: (id: number) => mutate<StocktakeDetail>(`/stocktakes/${id}/start`, json('POST', {}), ['stocktake']),
    voidStocktake: (id: number, reason: string) => mutate<StocktakeDetail>(`/stocktakes/${id}/void`, json('POST', { reason }), ['stocktake', 'confirm']),
    getStocktakeProgress: (id: number, userId?: number | null) => request(`/stocktakes/${id}/progress${toQuery({ user_id: userId })}`) as Promise<StocktakeProgress>,
    /** 录入盘点结果（电脑端与手机端同一接口，按 client_scan_id 去重） */
    uploadStocktakeScans: (id: number, scans: StocktakeScanInput[]) =>
        mutate<{ results: StocktakeScanResult[]; progress: StocktakeProgress }>(`/stocktakes/${id}/scans`, json('POST', scans), ['stocktake']),
    /** 未盘完时先返回 need_confirm，确认后带 confirm: true 再提交；user_id 为代提交的盘点人 */
    submitStocktake: (id: number, data: { user_id?: number; confirm?: boolean }) =>
        mutate<{ need_confirm: boolean; uncounted?: number; message?: string; stocktake?: StocktakeDetail }>(`/stocktakes/${id}/submit`, json('POST', data), ['stocktake']),
    getStocktakeDiffs: (id: number) => request(`/stocktakes/${id}/diffs`) as Promise<StocktakeDiffsView>,
    updateStocktakeDiff: (id: number, diffId: number, data: { reason_code?: string; action?: string; note?: string; product_id?: number }) =>
        request(`/stocktakes/${id}/diffs/${diffId}`, json('PUT', data)) as Promise<StocktakeDiffsView>,
    /** 全部按建议处理：未处理的差异按规则填上原因与处理方式 */
    applyStocktakeSuggestions: (id: number) =>
        request(`/stocktakes/${id}/diffs/apply-suggestions`, json('POST', {})) as Promise<StocktakeDiffsView & { applied: number }>,
    recountStocktake: (id: number, data: { bin_ids?: number[]; product_ids?: number[]; reason?: string }) =>
        mutate<StocktakeDetail>(`/stocktakes/${id}/recount`, json('POST', data), ['stocktake']),
    reviewConfirmStocktake: (id: number) => mutate<StocktakeDetail>(`/stocktakes/${id}/review-confirm`, json('POST', {}), ['stocktake', 'confirm', 'inventory', 'devices']),
    withdrawStocktakeConfirm: (id: number) => mutate<StocktakeDetail>(`/stocktakes/${id}/withdraw-confirm`, json('POST', {}), ['stocktake', 'confirm']),
    downloadStocktakeReport: (id: number) => downloadFile(`/stocktakes/${id}/report`, `盘点报告-${id}.csv`),

    // 年度在用设备核对
    getAssetChecks: (year: number) => request(`/asset-checks?year=${year}`) as Promise<AssetCheck[]>,
    saveAssetCheckResult: (id: number, data: { status: AssetCheck['status']; note?: string; location?: string }) =>
        mutate<AssetCheck>(`/asset-checks/${id}/result`, json('POST', data), ['devices']),

    // ============================================
    // 现场运维（S6）
    // ============================================
    // 运维档案、安装位置、设备类别、设备运行状态
    getSiteProfiles: () => request('/site-profiles') as Promise<SiteProfileRow[]>,
    getSiteProfile: (terminalId: number) => request(`/site-profiles/${terminalId}`) as Promise<SiteProfile>,
    saveSiteProfile: (terminalId: number, data: SiteProfileInput) =>
        mutate<SiteProfile>(`/site-profiles/${terminalId}`, json('PUT', data), ['site']),
    /** 改默认工程师前预览：原工程师在本院未完成的计划、工单、异常 */
    getSiteOpenWork: (terminalId: number, engineerId: number) =>
        request(`/site-profiles/${terminalId}/open-work?engineer_id=${engineerId}`) as Promise<SiteOpenWork>,
    getSiteLocations: (terminalId: number, all = false) =>
        request(`/site-locations${toQuery({ terminal_customer_id: terminalId, all: all ? 1 : undefined })}`) as Promise<SiteLocation[]>,
    createSiteLocation: (data: SiteLocationInput) => mutate<SiteLocation>('/site-locations', json('POST', data), ['site']),
    updateSiteLocation: (id: number, data: SiteLocationInput) => mutate<SiteLocation>(`/site-locations/${id}`, json('PUT', data), ['site']),
    setProductDeviceCategory: (productId: number, device_category: DeviceCategory | null) =>
        mutate<{ id: number; model_name: string; device_category: DeviceCategory | null }>(`/products/${productId}/device-category`, json('PUT', { device_category }), ['inventory', 'site']),
    getDeviceSite: (deviceId: number) => request(`/devices/${deviceId}/site`) as Promise<DeviceSiteView>,
    moveDeviceSite: (deviceId: number, data: { site_location_id: number; note?: string; photo_ids?: number[] }) =>
        mutate<DeviceSiteView>(`/devices/${deviceId}/site-move`, json('POST', data), ['site', 'devices']),
    suspendDevice: (deviceId: number, data: { reason: string; expected_resume_at?: string }) =>
        mutate<DeviceSiteView>(`/devices/${deviceId}/suspend`, json('POST', data), ['site', 'devices']),
    resumeDevice: (deviceId: number) => mutate<DeviceSiteView>(`/devices/${deviceId}/resume`, json('POST', {}), ['site', 'devices']),
    withdrawDevice: (deviceId: number, data: { reason: string; ref?: string }) =>
        mutate<DeviceSiteView>(`/devices/${deviceId}/withdraw`, json('POST', data), ['site', 'devices']),
    getEmergencyPlan: () => request('/system-settings/emergency-plan') as Promise<EmergencyPlanSetting>,
    saveEmergencyPlan: (attachment_id: number | null) =>
        mutate<EmergencyPlanSetting>('/system-settings/emergency-plan', json('PUT', { attachment_id }), ['site']),
    /** 巡查养护是否需要院方确认：BATCH 按批确认（默认）；NONE 提交即完成 */
    getInspectionConfirmMode: () => request('/system-settings/inspection-confirm-mode') as Promise<InspectionConfirmModeSetting>,
    saveInspectionConfirmMode: (value: 'BATCH' | 'NONE') =>
        mutate<InspectionConfirmModeSetting>('/system-settings/inspection-confirm-mode', json('PUT', { value }), ['site']),

    // 检查项、SOP 作业指导卡、计划规则、年度运维计划
    getCheckItems: (params: { device_category?: string; kind?: string; all?: boolean } = {}) =>
        request(`/check-items${toQuery({ device_category: params.device_category, kind: params.kind, all: params.all ? 1 : undefined })}`) as Promise<CheckItem[]>,
    createCheckItem: (data: CheckItemInput) => mutate<CheckItem>('/check-items', json('POST', data), ['site']),
    updateCheckItem: (id: number, data: CheckItemInput) => mutate<CheckItem>(`/check-items/${id}`, json('PUT', data), ['site']),
    resetCheckItemsPreset: (device_category: string, kind: string) =>
        mutate<{ items: CheckItem[]; sop: SopGuide | null }>('/check-items/reset-preset', json('POST', { device_category, kind }), ['site']),
    getSopGuide: (category: string, kind: string) =>
        request(`/sop-guides/${encodeURIComponent(category)}/${encodeURIComponent(kind)}`) as Promise<SopGuide | null>,
    saveSopGuide: (data: Partial<SopGuide> & { device_category: string; kind: string }) =>
        mutate<SopGuide>('/sop-guides', json('PUT', data), ['site']),
    getPlanRules: () => request('/plan-rules') as Promise<PlanRule[]>,
    savePlanRules: (rules: PlanRule[]) => mutate<PlanRule[]>('/plan-rules', json('PUT', { rules }), ['site']),
    getAnnualPlan: (year: number) => request(`/annual-plan?year=${year}`) as Promise<AnnualPlanView>,
    downloadAnnualPlan: (year: number) => downloadFile(`/annual-plan/export?year=${year}`, `年度运维计划-${year}.csv`),

    // 维修时限、分级规则、考核评分项与随堂考题
    getRepairSla: () => request('/system-settings/repair-sla') as Promise<SlaConfig>,
    saveRepairSla: (data: Partial<SlaConfig>) => mutate<SlaConfig>('/system-settings/repair-sla', json('PUT', data), ['site']),
    getRepairLevelRules: () => request('/repair-level-rules') as Promise<RepairLevelRule[]>,
    saveRepairLevelRules: (rules: RepairLevelRule[]) => mutate<RepairLevelRule[]>('/repair-level-rules', json('PUT', { rules }), ['site']),
    getExamItems: () => request('/exam-items') as Promise<ExamItem[]>,
    saveExamItems: (items: ExamItem[]) => mutate<ExamItem[]>('/exam-items', json('PUT', { items }), ['site']),
    getQuizQuestions: () => request('/quiz-questions') as Promise<QuizQuestion[]>,
    saveQuizQuestions: (questions: Array<Partial<QuizQuestion>>) =>
        mutate<QuizQuestion[]>('/quiz-questions', json('PUT', { questions }), ['site']),

    // 安装验收
    getAcceptances: (params: { status?: string; sales_contract_id?: number | null; terminal_customer_id?: number | null; mine?: boolean } = {}) =>
        request(`/acceptances${toQuery({ status: params.status, sales_contract_id: params.sales_contract_id, terminal_customer_id: params.terminal_customer_id, mine: params.mine ? 1 : undefined })}`) as Promise<Acceptance[]>,
    getAcceptance: (id: number) => request(`/acceptances/${id}`) as Promise<Acceptance>,
    /** 已审核、还有待验收设备的销售合同（验收建单选合同用） */
    getAcceptanceContracts: (terminalId?: number | null) =>
        request(`/acceptances/contracts${toQuery({ terminal_customer_id: terminalId })}`) as Promise<AcceptanceContract[]>,
    /** 验收测试项模板：新建验收单复制模板，已建的保留自己的副本 */
    getAcceptanceTestTemplate: () => request('/acceptance-tests') as Promise<AcceptanceTest[]>,
    saveAcceptanceTestTemplate: (tests: Array<Pick<AcceptanceTest, 'code' | 'name' | 'content'>>) =>
        mutate<AcceptanceTest[]>('/acceptance-tests', json('PUT', { tests }), ['site']),
    getAcceptanceCandidates: (salesContractId: number) =>
        request(`/acceptances/candidates?sales_contract_id=${salesContractId}`) as Promise<AcceptanceCandidate[]>,
    createAcceptance: (data: AcceptanceCreateInput) => mutate<Acceptance>('/acceptances', json('POST', data), ['site']),
    updateAcceptance: (id: number, data: { tests?: AcceptanceTest[]; devices?: Array<{ device_id: number; site_location_id: number; result?: 'PASS' | 'FAIL' }>; training_id?: number | null; hospital_acceptor?: string }) =>
        mutate<Acceptance>(`/acceptances/${id}`, json('PUT', data), ['site']),
    acceptanceTrial: (id: number) => mutate<Acceptance>(`/acceptances/${id}/trial`, json('POST', {}), ['site', 'devices']),
    /** 给出结论并发起院方确认（签名立即生效 / 短信等待）；不通过直接记为不通过 */
    acceptanceRequestConfirm: (id: number, data: AcceptanceConfirmInput) =>
        mutate<Acceptance>(`/acceptances/${id}/request-confirm`, json('POST', data), ['site', 'devices', 'contracts']),
    revokeAcceptance: (id: number, reason: string) =>
        mutate<Acceptance>(`/acceptances/${id}/revoke`, json('POST', { reason }), ['site', 'devices', 'contracts']),

    // 院方确认（巡查养护记录、维修工单、安装验收共用）
    getSiteConfirmations: (bizType: SiteConfirmation['biz_type'], bizId: number) =>
        request(`/site-confirmations?biz_type=${bizType}&biz_id=${bizId}`) as Promise<SiteConfirmation[]>,
    requestSiteConfirmation: (data: { biz_type: SiteConfirmation['biz_type']; biz_id: number } & SiteConfirmRequest) =>
        mutate<SiteConfirmation[]>('/site-confirmations', json('POST', data), ['site', 'devices', 'contracts']),
    resendSiteConfirmation: (id: number) => mutate<SiteConfirmation[]>(`/site-confirmations/${id}/resend`, json('POST', {}), ['site']),
    closeSiteConfirmationUnconfirmed: (id: number, note: string) =>
        mutate<SiteConfirmation[]>(`/site-confirmations/${id}/close-unconfirmed`, json('POST', { note }), ['site', 'devices', 'contracts']),
    /** 按批院方确认（巡查养护）：同一医院的一批记录一次签名或一条短信 */
    requestSiteConfirmationBatch: (biz_ids: number[], data: SiteConfirmRequest) =>
        mutate<BatchConfirmResult>('/site-confirmations/batch', json('POST', { biz_type: 'INSPECTION', biz_ids, ...data }), ['site']),

    // 巡查养护计划与记录
    getMaintenancePlans: (params: { status?: string; kind?: string; terminal_customer_id?: number | null; engineer_id?: number | null; mine?: boolean } = {}) =>
        request(`/maintenance-plans${toQuery({ status: params.status, kind: params.kind, terminal_customer_id: params.terminal_customer_id, engineer_id: params.engineer_id, mine: params.mine ? 1 : undefined })}`) as Promise<MaintenancePlan[]>,
    generateMaintenancePlans: () => mutate<{ created: number }>('/maintenance-plans/generate', json('POST', {}), ['site']),
    createSpecialPlan: (data: { device_id: number; reason: string; due_date?: string }) =>
        mutate<MaintenancePlan>('/maintenance-plans/special', json('POST', data), ['site']),
    reassignPlan: (id: number, to_user_id: number, reason: string) =>
        mutate<MaintenancePlan>(`/maintenance-plans/${id}/reassign`, json('POST', { to_user_id, reason }), ['site']),
    adjustPlan: (id: number, data: { plan_date?: string; due_date?: string; reason: string }) =>
        mutate<MaintenancePlan>(`/maintenance-plans/${id}/adjust`, json('POST', data), ['site']),
    batchReassignPlans: (plan_ids: number[], to_user_id: number, reason: string) =>
        mutate<BatchPlanUpdateResult>('/maintenance-plans/batch-reassign', json('POST', { plan_ids, to_user_id, reason }), ['site']),
    batchAdjustPlans: (plan_ids: number[], due_date: string, reason: string) =>
        mutate<BatchPlanUpdateResult>('/maintenance-plans/batch-adjust', json('POST', { plan_ids, due_date, reason }), ['site']),
    /** 一键批量完成：检查项全部按正常生成记录并提交（可选附带共用现场照片或附件）；需现场填写的计划跳过并说明原因 */
    batchCompleteInspections: (plan_ids: number[], note?: string, photo_ids?: number[]) =>
        mutate<BatchCompleteResult>('/inspection-records/batch-complete', json('POST', { plan_ids, note, photo_ids }), ['site']),
    getInspectionRecords: (params: { device_id?: number | null; terminal_customer_id?: number | null; kind?: string; status?: string; month?: string; mine?: boolean } = {}) =>
        request(`/inspection-records${toQuery({ device_id: params.device_id, terminal_customer_id: params.terminal_customer_id, kind: params.kind, status: params.status, month: params.month, mine: params.mine ? 1 : undefined })}`) as Promise<InspectionRecordRow[]>,
    getInspectionRecord: (id: number) => request(`/inspection-records/${id}`) as Promise<InspectionRecord>,
    addInspectionRecordAttachments: (id: number, photo_ids: number[]) =>
        mutate<InspectionRecord>(`/inspection-records/${id}/attachments`, json('POST', { photo_ids }), ['site']),
    printInspectionRecord: (id: number) => openHtml(`/inspection-records/${id}/print`, `巡查养护记录-${id}.html`),
    correctInspectionRecord: (id: number, data: { reason: string; results?: CheckResultInput[]; note?: string }) =>
        mutate<InspectionRecord>(`/inspection-records/${id}/correct`, json('POST', data), ['site']),
    voidInspectionRecord: (id: number, reason: string) =>
        mutate<InspectionRecord>(`/inspection-records/${id}/void`, json('POST', { reason }), ['site']),

    // 异常跟踪
    getSiteIssues: (params: { status?: string; mine?: boolean; terminal_customer_id?: number | null; device_id?: number | null } = {}) =>
        request(`/site-issues${toQuery({ status: params.status, mine: params.mine ? 1 : undefined, terminal_customer_id: params.terminal_customer_id, device_id: params.device_id })}`) as Promise<SiteIssue[]>,
    getSiteIssue: (id: number) => request(`/site-issues/${id}`) as Promise<SiteIssue>,
    createSiteIssue: (data: SiteIssueInput) => mutate<SiteIssue>('/site-issues', json('POST', data), ['site']),
    closeSiteIssue: (id: number, data: { verify_result: string; photo_ids?: number[] }) =>
        mutate<SiteIssue>(`/site-issues/${id}/close`, json('POST', data), ['site']),
    siteIssueToRepair: (id: number) => mutate<SiteIssue>(`/site-issues/${id}/to-repair`, json('POST', {}), ['site', 'devices']),
    transferSiteIssue: (id: number, to_user_id: number, reason: string) =>
        mutate<SiteIssue>(`/site-issues/${id}/transfer`, json('POST', { to_user_id, reason }), ['site']),
    adjustSiteIssueDue: (id: number, due_date: string, reason: string) =>
        mutate<SiteIssue>(`/site-issues/${id}/adjust-due`, json('POST', { due_date, reason }), ['site']),

    // 维修：时限、现场 / 返厂、送修单
    getRepairSite: (id: number) => request(`/repairs/${id}/site`) as Promise<RepairSiteView>,
    /** 响应、到场、挂起、恢复处理、已恢复、调级、改方式、改派、取消、返厂完成 */
    repairSiteAction: (id: number, action: 'respond' | 'onsite' | 'hold' | 'resume' | 'recover' | 'set-level' | 'set-mode' | 'reassign' | 'cancel' | 'depot-complete', body: Record<string, unknown> = {}) =>
        mutate<RepairSiteView>(`/repairs/${id}/${action}`, json('POST', body), ['site', 'devices', 'inventory', 'warehouse']),
    getRepairOuts: (params: { status?: string; ticket_id?: number | null } = {}) =>
        request(`/repair-outs${toQuery({ status: params.status, ticket_id: params.ticket_id })}`) as Promise<RepairOut[]>,
    createRepairOut: (data: { ticket_id?: number | null; device_id?: number | null; part_product_id?: number | null; part_sn?: string; supplier_id: number; eta?: string }) =>
        mutate<RepairOut>('/repair-outs', json('POST', data), ['site']),
    sendRepairOut: (id: number, data: { sent_at?: string; waybill?: string; eta?: string }) =>
        mutate<RepairOut>(`/repair-outs/${id}/send`, json('POST', data), ['site']),
    returnRepairOut: (id: number, data: { returned_at?: string; result: string; fee?: number | null }) =>
        mutate<RepairOut>(`/repair-outs/${id}/return`, json('POST', data), ['site']),

    // 培训考核、新进人员
    getTrainings: (params: { terminal_customer_id?: number | null; mine?: boolean } = {}) =>
        request(`/trainings${toQuery({ terminal_customer_id: params.terminal_customer_id, mine: params.mine ? 1 : undefined })}`) as Promise<Training[]>,
    getTraining: (id: number) => request(`/trainings/${id}`) as Promise<Training>,
    createTraining: (data: TrainingInput) => mutate<Training>('/trainings', json('POST', data), ['site']),
    addTrainingPhotos: (id: number, photo_ids: number[]) => mutate<Training>(`/trainings/${id}/photos`, json('POST', { photo_ids }), ['site']),
    addTrainingAttachments: (id: number, attachment_ids: number[]) =>
        mutate<Training>(`/trainings/${id}/attachments`, json('POST', { attachment_ids }), ['site']),
    setTrainingQuizEnabled: (id: number, quiz_enabled: boolean) =>
        mutate<Training>(`/trainings/${id}/quiz-setting`, json('PUT', { quiz_enabled }), ['site']),
    addTrainingAttendee: (id: number, data: AttendeeInput) => mutate<Training>(`/trainings/${id}/attendees`, json('POST', data), ['site']),
    voidTrainingAttendee: (attendeeId: number, reason: string) =>
        mutate<Training>(`/training-attendees/${attendeeId}/void`, json('POST', { reason }), ['site']),
    scoreTrainingAttendee: (attendeeId: number, data: { scores: Record<string, number>; retest?: boolean; exam_note?: string; exam_photo_ids?: number[] }) =>
        mutate<{ result: { total: number; passed: boolean; failed_keys: string[] }; training: Training }>(`/training-attendees/${attendeeId}/scores`, json('POST', data), ['site']),
    batchScoreTrainingAttendees: (trainingId: number, data: { attendee_ids: number[]; scores: Record<string, number>; exam_note?: string; exam_photo_ids?: number[]; retest?: boolean }) =>
        mutate<{ scored_count: number; skipped_count: number; result: { total: number; passed: boolean; failed_keys: string[] }; training: Training }>(`/trainings/${trainingId}/batch-score`, json('POST', data), ['site']),
    addTrainingAttendeeEvidence: (attendeeId: number, data: { exam_note?: string; exam_photo_ids?: number[] }) =>
        mutate<Training>(`/training-attendees/${attendeeId}/evidence`, json('POST', data), ['site']),
    correctExamScore: (scoreId: number, data: { score: number; reason: string }) =>
        mutate<Training>(`/exam-scores/${scoreId}/correct`, json('POST', data), ['site']),
    printTraining: (id: number) => openHtml(`/trainings/${id}/print`, `培训签到-${id}.html`),
    getNewStaff: (terminalId?: number | null) => request(`/new-staff${toQuery({ terminal_customer_id: terminalId })}`) as Promise<NewStaff[]>,
    registerNewStaff: (data: { terminal_customer_id: number; name: string; dept_name?: string; phone: string }) =>
        mutate<NewStaff>('/new-staff', json('POST', data), ['site']),

    // SPD 对接核查
    getSpdChecks: (params: { month?: string; terminal_customer_id?: number | null; mine?: boolean } = {}) =>
        request(`/spd-checks${toQuery({ month: params.month, terminal_customer_id: params.terminal_customer_id, mine: params.mine ? 1 : undefined })}`) as Promise<SpdCheck[]>,
    getSpdCheck: (id: number) => request(`/spd-checks/${id}`) as Promise<SpdCheck>,
    saveSpdCheck: (id: number, data: SpdCheckInput) => mutate<SpdCheck>(`/spd-checks/${id}`, json('PUT', data), ['site']),
    submitSpdCheck: (id: number, data: SpdCheckInput) => mutate<SpdCheck>(`/spd-checks/${id}/submit`, json('POST', data), ['site']),
    spdCheckToIssue: (id: number, data: { description: string; severity?: string }) =>
        mutate<SiteIssue>(`/spd-checks/${id}/to-issue`, json('POST', data), ['site']),

    // 考核看板、证据包、台账、运维月报
    getAssessmentBoard: (params: { from?: string; to?: string; terminal_customer_id?: number | null } = {}) =>
        request(`/assessment/board${toQuery(params)}`) as Promise<AssessmentBoard>,
    downloadEvidence: (params: { terminal_customer_id: number; from?: string; to?: string }) =>
        downloadFile(`/assessment/evidence${toQuery(params)}`, `考核证据包-${params.terminal_customer_id}.zip`),
    downloadLedger: (code: 'hw-tz-01' | 'hw-tz-02' | 'hw-tz-03', params: { from?: string; to?: string; terminal_customer_id?: number | null } = {}) =>
        downloadFile(`/ledgers/${code}${toQuery(params)}`, `${code.toUpperCase()}.zip`),
    getMonthlyReports: () => request('/monthly-reports') as Promise<MonthlyReportListItem[]>,
    getMonthlyReport: (month: string) => request(`/monthly-reports/${month}`) as Promise<MonthlyReport>,
    saveMonthlyReport: (month: string, data: MonthlyReportInput) => mutate<MonthlyReport>(`/monthly-reports/${month}`, json('PUT', data), ['site']),
    regenerateMonthlyReport: (month: string) => mutate<MonthlyReport>(`/monthly-reports/${month}/regenerate`, json('POST', {}), ['site']),
    finalizeMonthlyReport: (month: string) => mutate<MonthlyReport>(`/monthly-reports/${month}/finalize`, json('POST', {}), ['site']),
    reopenMonthlyReport: (month: string, reason: string) =>
        mutate<MonthlyReport>(`/monthly-reports/${month}/reopen`, json('POST', { reason }), ['site']),
    printMonthlyReport: (month: string) => openHtml(`/monthly-reports/${month}/print`, `运维月报-${month}.html`),

    // 期初数据导入（WP3）：模板、读取上传文件、预览、整批导入、导入记录
    getImportKinds: () => request('/import/kinds') as Promise<ImportKindView[]>,
    downloadImportTemplate: (kind: ImportKind) => downloadFile(`/import/${kind}/template`, `期初导入模板-${kind}.xlsx`),
    parseImportFile: (kind: ImportKind, file: File) => {
        const form = new FormData();
        form.append('file', file, file.name);
        return request(`/import/${kind}/parse`, { method: 'POST', body: form }) as Promise<ImportParseResult>;
    },
    previewImport: (kind: ImportKind, rows: SourceRow[]) =>
        request(`/import/${kind}/preview`, json('POST', { rows })) as Promise<ImportPreviewResult>,
    commitImport: (kind: ImportKind, rows: SourceRow[], file_name: string | null) =>
        mutate<ImportCommitResult>(`/import/${kind}/commit`, json('POST', { rows, file_name }), ['contracts', 'inventory', 'stats', 'devices', 'stockDocuments', 'warehouse', 'site']),
    getImportBatches: (kind?: ImportKind | null) => request(`/import/batches${kind ? `?kind=${kind}` : ''}`) as Promise<ImportBatch[]>,
    checkImportUndo: (batchId: number) => request(`/import/batches/${batchId}/undo-check`) as Promise<ImportUndoCheck>,
    undoImport: (batchId: number, reason: string) =>
        mutate<ImportUndoResult>(`/import/batches/${batchId}/undo`, json('POST', { reason }), ['contracts', 'inventory', 'stats', 'devices', 'stockDocuments', 'warehouse', 'site']),
};

/** 查询串：跳过空值 */
function toQuery(params: Record<string, string | number | boolean | null | undefined>): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null || v === '') continue;
        qs.append(k, String(v));
    }
    const s = qs.toString();
    return s ? `?${s}` : '';
}

/** 下载 / 打印请求：带登录 Cookie；失败时抛出后端的中文提示 */
async function fetchFile(endpoint: string): Promise<Response> {
    const res = await fetch(`${API_URL}${endpoint}`, { credentials: 'include' });
    if (!res.ok) {
        let message = `下载失败：${res.status}`;
        try { message = (await res.json())?.error || message; } catch { /* 非 JSON */ }
        if (res.status === 401) useStore.getState().setCurrentUser(null);
        throw new ApiError(message, res.status);
    }
    return res;
}

/**
 * 打印版式（S6 巡查记录、培训签到表、运维月报）：带登录 Cookie 取 HTML 后在新窗口打开。
 * 先同步开窗（须在点击事件里直接调用），避免取数后再开窗被浏览器拦截；被拦截时改为下载 HTML。
 */
async function openHtml(endpoint: string, fallbackName: string): Promise<void> {
    const win = window.open('', '_blank');
    try {
        const html = await (await fetchFile(endpoint)).text();
        if (!win) {
            const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = fallbackName;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            return;
        }
        win.document.open();
        win.document.write(html);
        win.document.close();
    } catch (e) {
        win?.close();
        throw e;
    }
}

/** 下载文件（CSV 报表等）：带登录 Cookie 请求，文件名取 Content-Disposition */
async function downloadFile(endpoint: string, fallbackName: string): Promise<void> {
    const res = await fetchFile(endpoint);
    const disposition = res.headers.get('Content-Disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const plain = /filename="?([^";]+)"?/i.exec(disposition);
    const name = star ? decodeURIComponent(star[1]) : plain ? plain[1] : fallbackName;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
