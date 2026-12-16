


import express from 'express';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import cors from 'cors';
import { fileURLToPath } from 'url';
import {
    purchaseContractCreateSchema,
    purchaseContractChangeSchema,
    purchaseContractUpdateSchema,
    salesContractCreateSchema,
    salesContractChangeSchema,
    salesContractUpdateSchema,
    contractLineCreateSchema,
    contractLineUpdateSchema,
    purchaseInboundSchema,
    salesOutboundSchema,
    stockExecBatchSchema,
    paymentCreateSchema,
    receiptCreateSchema,
    invoiceCreateSchema,
    contractAuditUpdateSchema,
} from '../shared/schemas/contract';
import {
    buildKnownFieldTypes,
    calculateLineAmount,
    calculateAmountTotal,
    calculatePaymentStatus,
    calculateReceiptStatus,
    calculateSuggestedDeduction,
    CONTRACT_AUDIT_STATUSES,
    validateCustomFieldPayload,
    validateDeviceUpdatePayload,
    validateAmountNotExceedLimit,
    validateContractAmountExactMatch,
    validateContractAuditTransition,
    validateContractRevokeApproval,
    validateContractLineAmountWithinTotal,
    validateEnumItemPayload,
    validateEnumTypePayload,
    validateExactAmount,
    validateLoanContractDates,
    validateOptionalAmount,
    validatePositiveQuantity,
    validateProductPayload,
    validateRequiredText,
    validateOptionalNonNegativeAmount,
    validatePurchaseContractDates,
    validateReturnQuantityAgainstShipped,
    validateSalesContractDates,
    validateTrackedAmountWithinContractTotal,
    roundCurrencyAmount,
} from '../shared/domain/business';
import { assertExecutable, buildKeyContent } from '../shared/domain/contractFlow';
import { localDate } from '../shared/domain/workCalendar';
import { FlowError, FlowViews, initFlowSchema, runFlowSchedulerOnce, setupFlow, startFlowScheduler, type ContractOps } from './flow';
import { FinanceService, initFinanceSchema, notifyPendingReceipt, receiptConfirmStatus, registerFinanceRoutes, runPaymentTermScheduler } from './finance';
import { registerStockReversalRoutes } from './stock/reversal';
import { ContractStockExec } from './stock/contractExec';
import { ReturnStock } from './stock/returns';
import { initNotifySchema, NotifyService, registerNotifyRoutes, runDailyDigest, runDailyScan, runNotifyTick, runWeeklyDigest, startNotifyJobs, type DigestDeps } from './notify';
import { createIdempotencyMiddleware, registerMobileRoutes, registerWechatRoutes, RepairService } from './mobile';
import { initWarehouseSchema, runWarehouseJobs, setupWarehouse, startWarehouseJobs, type WarehouseJobDeps } from './warehouse';
import { movementTypeLabel } from '../shared/domain/inventory';
import { initSiteSchema, runSiteJobsAt, setupSite, startSiteJobs } from './site';
import { createTodoCollector, registerTodoRoutes, type WarehouseTodoSource } from './todos';
import { setupImport } from './import';
import { publicBaseUrl as notifyPublicBaseUrl } from './notify/channels';
import { loadAuthUser, RequestScope } from './auth/service';
import { signDeviceCode } from '../shared/domain/deviceCode';
import { createHmac } from 'node:crypto';
import { validateTermsTotal } from '../shared/domain/paymentTerms';
import { getCompanyTypeLabel } from '../shared/domain/company';
import {
    actorId,
    actorName,
    deviceScopeSql,
    initAuthSchema,
    isAuthOff,
    scopeCanSee,
    scopeFilter,
    setupAuth,
    startAuthJobs,
    stopAuthJobs,
    validateContractOwner,
} from './auth';
import { terminalCustomerRefs } from './terminalCustomers';
import { unifyTerminalCustomers } from './migrate-terminal-customers';
import { allocateCode, initCodeGenSchema, registerCode } from './codeGen';
import { calculateWarrantyEndDate } from '../shared/domain/siteOps';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3001);
const DB_PATH = (() => {
    const p = process.env.EMS_DB_PATH;
    if (!p) return path.join(__dirname, 'ems.db');
    if (p === ':memory:') return p;
    return path.resolve(p);
})();

// Ensure DB directory exists (file DB only)
if (DB_PATH !== ':memory:') {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// Initialize Database
let db: Database.Database;
try {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON'); 
    console.log(`Database connected at ${DB_PATH}`);
} catch (e) {
    console.error("Failed to open database", e);
    (process as any).exit(1);
}

// 开发时前端经 Vite 代理同源访问；直连后端的来源需在 EMS_CORS_ORIGIN 中列出（逗号分隔）
app.use(cors({
    origin: (process.env.EMS_CORS_ORIGIN || 'http://localhost:3000').split(',').map((o) => o.trim()),
    credentials: true,
}));
// 附件以 base64 上传，单独放宽请求体上限（须在全局 JSON 解析之前）
app.use('/api/attachments', express.json({ limit: '30mb' }));
// 期初数据导入（WP3）：预览与导入一次提交整批行
app.use('/api/import', express.json({ limit: '20mb' }));
app.use(express.json());

// Request Logger
app.use((req, res, next) => {
    console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
    next();
});

// 登录、权限、数据范围、金额脱敏（见 backend/auth）
setupAuth(app, db);
// 手机端写请求带 X-Request-Id 时去重（S4）
app.use(createIdempotencyMiddleware(db));

const getFirstValidationMessage = (
    flattened: { fieldErrors?: Record<string, string[] | undefined>; formErrors?: string[] },
    fallback = '参数校验失败'
) => {
    const fieldErrors = flattened.fieldErrors || {};
    for (const messages of Object.values(fieldErrors)) {
        if (Array.isArray(messages) && messages[0]) {
            return String(messages[0]);
        }
    }
    if (Array.isArray(flattened.formErrors) && flattened.formErrors[0]) {
        return String(flattened.formErrors[0]);
    }
    return fallback;
};

const REPAIR_STATUS_NAMES = ['待处理', '维修中', '已完成'] as const;

const getFirstRuleViolationMessage = (
    violations: Array<{ message: string }>,
    fallback = '参数校验失败'
) => violations[0]?.message || fallback;

const normalizeDisplayLocations = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    return Array.from(
        new Set(value.filter((item): item is string => typeof item === 'string' && item.trim() !== ''))
    );
};

const normalizeConditionRules = (value: unknown) =>
    Array.isArray(value) ? value : [];

const parseProductBomPayload = (value: unknown) => (Array.isArray(value) ? value : []);

const validateBomMaterialReferences = (
    bom: Array<{ material_id?: unknown }>
): Array<{ field: string; message: string }> => {
    const materialIds = Array.from(
        new Set(
            bom
                .map((item) => Number(item?.material_id))
                .filter((id) => Number.isInteger(id) && id > 0)
        )
    );

    if (materialIds.length === 0) return [];

    const placeholders = materialIds.map(() => '?').join(',');
    const rows = db
        .prepare(`SELECT id, material_attribute FROM products WHERE id IN (${placeholders})`)
        .all(...materialIds) as Array<{ id: number; material_attribute: string }>;

    const rowMap = new Map(rows.map((row) => [Number(row.id), row]));
    const violations: Array<{ field: string; message: string }> = [];

    bom.forEach((item, index) => {
        const materialId = Number(item?.material_id);
        if (!Number.isInteger(materialId) || materialId <= 0) return;

        const material = rowMap.get(materialId);
        if (!material) {
            violations.push({
                field: `bom[${index}].material_id`,
                message: `BOM 子件不存在: ID=${materialId}`,
            });
            return;
        }

        if (String(material.material_attribute || '') !== 'PART') {
            violations.push({
                field: `bom[${index}].material_id`,
                message: 'BOM 子件必须选择物料属性为 PART 的产品',
            });
        }
    });

    return violations;
};

const buildCustomFieldTypeMap = (entityType: string, currentFieldId?: number) => {
    const customFields = db
        .prepare(
            'SELECT id, key, field_type FROM custom_field_definitions WHERE entity_type = ?'
        )
        .all(entityType) as Array<{ id: number; key: string; field_type: string }>;

    return buildKnownFieldTypes(
        entityType,
        customFields
            .filter((field) => !currentFieldId || Number(field.id) !== currentFieldId)
            .map((field) => ({ key: field.key, field_type: field.field_type }))
    );
};

const getEnumCodes = () =>
    (db.prepare('SELECT code FROM enum_types').all() as Array<{ code: string }>).map((row) => row.code);

type ContractTypeCode = 'PURCHASE' | 'SALES';

const getContractTableName = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';

const getContractLineTableName = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE' ? 'purchase_contract_lines' : 'sales_contract_lines';

const getContractExecutedField = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE' ? 'delivered_quantity' : 'shipped_quantity';

const getContractLabel = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE' ? '采购合同' : '销售合同';

const getContractAuditStatus = (contract: any): string => {
    const raw = String(contract?.audit_status || 'DRAFT').trim().toUpperCase();
    return CONTRACT_AUDIT_STATUSES.includes(raw as any) ? raw : 'DRAFT';
};

const isContractFrozen = (contract: any) => getContractAuditStatus(contract) === 'APPROVED';

const getFrozenContractMessage = (contractType: ContractTypeCode) =>
    `${getContractLabel(contractType)}已审核通过，原始数据已冻结，请通过变更流程处理`;

const getBlockedOperationalStatusMessage = (contractType: ContractTypeCode, status: string) =>
    `${getContractLabel(contractType)}当前状态为 ${status}，禁止继续执行该操作`;

const getContractLineSummary = (contractType: ContractTypeCode, contractId: number) => {
    const tableName = getContractLineTableName(contractType);
    const executedField = getContractExecutedField(contractType);
    const row = db.prepare(`
        SELECT
            COUNT(*) as line_count,
            COALESCE(SUM(quantity), 0) as planned_quantity,
            COALESCE(SUM(${executedField}), 0) as executed_quantity,
            COALESCE(SUM(amount), 0) as goods_amount
        FROM ${tableName}
        WHERE contract_id = ?
    `).get(contractId) as any;

    return {
        line_count: Number(row?.line_count || 0),
        planned_quantity: Number(row?.planned_quantity || 0),
        executed_quantity: Number(row?.executed_quantity || 0),
        goods_amount: roundCurrencyAmount(row?.goods_amount || 0),
    };
};

const getPurchaseFinancialSummary = (contractId: number) => {
    const paymentRow = db
        .prepare('SELECT COALESCE(SUM(amount), 0) as amount FROM payment_records WHERE contract_id = ?')
        .get(contractId) as any;
    const invoiceRow = db
        .prepare("SELECT COALESCE(SUM(amount), 0) as amount FROM invoice_records WHERE contract_id = ? AND contract_type = 'PURCHASE'")
        .get(contractId) as any;

    return {
        paid_amount: roundCurrencyAmount(paymentRow?.amount || 0),
        invoiced_amount: roundCurrencyAmount(invoiceRow?.amount || 0),
    };
};

const getSalesFinancialSummary = (contractId: number) => {
    // 待确认、被退回的收款不计入已收（S3 收款确认）
    const receiptRow = db
        .prepare("SELECT COALESCE(SUM(amount), 0) as amount FROM receipt_records WHERE contract_id = ? AND COALESCE(confirm_status, 'CONFIRMED') = 'CONFIRMED'")
        .get(contractId) as any;
    const invoiceRow = db
        .prepare("SELECT COALESCE(SUM(amount), 0) as amount FROM invoice_records WHERE contract_id = ? AND contract_type = 'SALES'")
        .get(contractId) as any;

    return {
        received_amount: roundCurrencyAmount(receiptRow?.amount || 0),
        invoiced_amount: roundCurrencyAmount(invoiceRow?.amount || 0),
    };
};

const syncPurchaseContractAggregates = (contractId: number) => {
    const contract = db.prepare('SELECT total_amount, adjustment_amount FROM purchase_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) return null;

    const lineSummary = getContractLineSummary('PURCHASE', contractId);
    const financialSummary = getPurchaseFinancialSummary(contractId);
    const paymentProgress = calculatePaymentStatus(financialSummary.paid_amount, Number(contract.total_amount || 0));

    db.prepare(`
        UPDATE purchase_contracts
        SET goods_amount = ?,
            paid_amount = ?,
            invoiced_amount = ?,
            payment_progress_id = ?
        WHERE id = ?
    `).run(
        lineSummary.goods_amount,
        financialSummary.paid_amount,
        financialSummary.invoiced_amount,
        paymentProgress,
        contractId
    );

    return {
        goods_amount: lineSummary.goods_amount,
        adjustment_amount: roundCurrencyAmount(contract.adjustment_amount || 0),
        paid_amount: financialSummary.paid_amount,
        invoiced_amount: financialSummary.invoiced_amount,
        payment_progress_id: paymentProgress,
    };
};

const syncSalesContractAggregates = (contractId: number) => {
    const contract = db.prepare('SELECT total_amount, adjustment_amount FROM sales_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) return null;

    const lineSummary = getContractLineSummary('SALES', contractId);
    const financialSummary = getSalesFinancialSummary(contractId);
    const receiveProgress = calculateReceiptStatus(financialSummary.received_amount, Number(contract.total_amount || 0));
    const invoiceProgress = financialSummary.invoiced_amount >= Number(contract.total_amount || 0)
        ? 'COMPLETED'
        : financialSummary.invoiced_amount > 0
            ? 'PARTIAL'
            : 'NOT_STARTED';
    const pendingInvoiceAmount = Math.max(0, roundCurrencyAmount(Number(contract.total_amount || 0) - financialSummary.invoiced_amount));

    db.prepare(`
        UPDATE sales_contracts
        SET goods_amount = ?,
            received_amount = ?,
            invoiced_amount = ?,
            receivable_amount = ?,
            pending_invoice_amount = ?,
            receive_progress_id = ?,
            invoice_progress_id = ?
        WHERE id = ?
    `).run(
        lineSummary.goods_amount,
        financialSummary.received_amount,
        financialSummary.invoiced_amount,
        roundCurrencyAmount(contract.total_amount || 0),
        pendingInvoiceAmount,
        receiveProgress,
        invoiceProgress,
        contractId
    );

    return {
        goods_amount: lineSummary.goods_amount,
        adjustment_amount: roundCurrencyAmount(contract.adjustment_amount || 0),
        received_amount: financialSummary.received_amount,
        invoiced_amount: financialSummary.invoiced_amount,
        receivable_amount: roundCurrencyAmount(contract.total_amount || 0),
        pending_invoice_amount: pendingInvoiceAmount,
        receive_progress_id: receiveProgress,
        invoice_progress_id: invoiceProgress,
    };
};

const getContractEditBlockMessage = (contractType: ContractTypeCode, contract: any): string | null => {
    const auditStatus = getContractAuditStatus(contract);
    if (auditStatus === 'PENDING_APPROVAL') {
        return `${getContractLabel(contractType)}正在审批中，请先撤回`;
    }
    if (auditStatus === 'APPROVED') {
        return getFrozenContractMessage(contractType);
    }
    if (auditStatus === 'VOID') {
        return `${getContractLabel(contractType)}已作废，禁止直接修改原始数据`;
    }
    return null;
};

/** 执行门禁：入库、出库、收付款、发票登记要求合同已审核（S2 需求 7.3） */
const getContractOperationalBlockMessage = (contractType: ContractTypeCode, contract: any, operation: string): string | null => {
    const auditStatus = getContractAuditStatus(contract);
    if (auditStatus === 'VOID') {
        return getBlockedOperationalStatusMessage(contractType, auditStatus);
    }
    return assertExecutable(auditStatus, operation);
};

const validatePurchaseContractAmounts = (
    contractId: number,
    totalAmount: unknown,
    adjustmentAmount: unknown
) => {
    const lineSummary = getContractLineSummary('PURCHASE', contractId);
    const financialSummary = getPurchaseFinancialSummary(contractId);
    return [
        ...validateContractLineAmountWithinTotal(lineSummary.goods_amount, totalAmount, adjustmentAmount),
        ...validateTrackedAmountWithinContractTotal(financialSummary.paid_amount, totalAmount, {
            field: 'paid_amount',
            label: '已付款金额',
        }),
        ...validateTrackedAmountWithinContractTotal(financialSummary.invoiced_amount, totalAmount, {
            field: 'invoiced_amount',
            label: '已到票金额',
        }),
    ];
};

const validateSalesContractAmounts = (
    contractId: number,
    totalAmount: unknown,
    adjustmentAmount: unknown
) => {
    const lineSummary = getContractLineSummary('SALES', contractId);
    const financialSummary = getSalesFinancialSummary(contractId);
    return [
        ...validateContractLineAmountWithinTotal(lineSummary.goods_amount, totalAmount, adjustmentAmount),
        ...validateTrackedAmountWithinContractTotal(financialSummary.received_amount, totalAmount, {
            field: 'received_amount',
            label: '已收款金额',
        }),
        ...validateTrackedAmountWithinContractTotal(financialSummary.invoiced_amount, totalAmount, {
            field: 'invoiced_amount',
            label: '已开票金额',
        }),
    ];
};


const createHttpError = (status: number, message: string, details?: unknown) => {
    const error = new Error(message) as Error & { status?: number; details?: unknown };
    error.status = status;
    error.details = details;
    return error;
};

type ContractLineDraftPayload = {
    id?: number;
    product_model_id: number;
    product_name?: string;
    quantity: number;
    unit_price: number;
};

type PreparedContractLineDraft = {
    id?: number;
    product_model_id: number;
    product_name: string;
    quantity: number;
    unit_price: number;
    amount: number;
};

const getContractFinancialSummary = (contractType: ContractTypeCode, contractId: number) =>
    contractType === 'PURCHASE'
        ? getPurchaseFinancialSummary(contractId)
        : getSalesFinancialSummary(contractId);

const validateContractTrackedAmounts = (
    contractType: ContractTypeCode,
    contractId: number,
    totalAmount: unknown
) => {
    const financialSummary = getContractFinancialSummary(contractType, contractId) as any;
    if (contractType === 'PURCHASE') {
        return [
            ...validateTrackedAmountWithinContractTotal(financialSummary.paid_amount, totalAmount, {
                field: 'paid_amount',
                label: '已付款金额',
            }),
            ...validateTrackedAmountWithinContractTotal(financialSummary.invoiced_amount, totalAmount, {
                field: 'invoiced_amount',
                label: '已到票金额',
            }),
        ];
    }

    return [
        ...validateTrackedAmountWithinContractTotal(financialSummary.received_amount, totalAmount, {
            field: 'received_amount',
            label: '已收款金额',
        }),
        ...validateTrackedAmountWithinContractTotal(financialSummary.invoiced_amount, totalAmount, {
            field: 'invoiced_amount',
            label: '已开票金额',
        }),
    ];
};

const getContractSyncAggregates = (contractType: ContractTypeCode, contractId: number) =>
    contractType === 'PURCHASE'
        ? syncPurchaseContractAggregates(contractId)
        : syncSalesContractAggregates(contractId);

const getDraftLineModifyBlockedMessage = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE'
        ? '该明细行已有入库记录，无法修改'
        : '该明细行已有发货记录，无法修改';

const getDraftLineDeleteBlockedMessage = (contractType: ContractTypeCode) =>
    contractType === 'PURCHASE'
        ? '该明细行已有入库记录，无法删除'
        : '该明细行已有发货记录，无法删除';

const prepareContractLineDrafts = (
    contractType: ContractTypeCode,
    contractId: number | null,
    lines: ContractLineDraftPayload[]
) => {
    const tableName = getContractLineTableName(contractType);
    const executedField = getContractExecutedField(contractType);
    const existingLines = contractId
        ? (db.prepare(`SELECT * FROM ${tableName} WHERE contract_id = ? ORDER BY id ASC`).all(contractId) as any[])
        : [];
    const existingLineMap = new Map<number, any>(existingLines.map((line) => [Number(line.id), line]));
    const seenIds = new Set<number>();

    const prepared = lines.map((rawLine) => {
        const lineId = rawLine.id !== undefined ? Number(rawLine.id) : undefined;
        if (lineId !== undefined) {
            if (seenIds.has(lineId)) {
                throw createHttpError(400, '合同明细不能重复提交同一行');
            }
            seenIds.add(lineId);
        }

        const existingLine = lineId !== undefined ? existingLineMap.get(lineId) : null;
        if (lineId !== undefined && !existingLine) {
            throw createHttpError(404, '合同明细行不存在');
        }

        const product = db.prepare('SELECT id, model_name FROM products WHERE id=?').get(rawLine.product_model_id) as any;
        if (!product) {
            throw createHttpError(404, '产品型号不存在');
        }

        let productName = rawLine.product_name;
        if (!productName) {
            if (existingLine && Number(existingLine.product_model_id) === Number(rawLine.product_model_id)) {
                productName = existingLine.product_name;
            } else {
                productName = product?.model_name || existingLine?.product_name || '';
            }
        }

        const quantity = Number(rawLine.quantity);
        const unitPrice = roundCurrencyAmount(rawLine.unit_price);
        const amount = roundCurrencyAmount(calculateLineAmount(quantity, unitPrice));

        if (existingLine && Number(existingLine[executedField] || 0) > 0) {
            const changed = Number(existingLine.product_model_id) !== Number(rawLine.product_model_id)
                || Number(existingLine.quantity) !== quantity
                || roundCurrencyAmount(existingLine.unit_price) !== unitPrice
                || String(existingLine.product_name || '') !== String(productName || '');
            if (changed) {
                throw createHttpError(409, getDraftLineModifyBlockedMessage(contractType));
            }
        }

        return {
            id: lineId,
            product_model_id: Number(rawLine.product_model_id),
            product_name: String(productName || ''),
            quantity,
            unit_price: unitPrice,
            amount,
        } satisfies PreparedContractLineDraft;
    });

    const preparedIdSet = new Set(prepared.filter((line) => line.id !== undefined).map((line) => Number(line.id)));
    for (const existingLine of existingLines) {
        if (preparedIdSet.has(Number(existingLine.id))) continue;
        if (Number(existingLine[executedField] || 0) > 0) {
            throw createHttpError(409, getDraftLineDeleteBlockedMessage(contractType));
        }
    }

    return {
        prepared,
        nextGoodsAmount: calculateAmountTotal(prepared.map((line) => line.amount)),
    };
};

const applyContractLineDrafts = (
    contractType: ContractTypeCode,
    contractId: number,
    preparedLines: PreparedContractLineDraft[]
) => {
    const tableName = getContractLineTableName(contractType);
    const executedField = getContractExecutedField(contractType);
    const existingLines = db.prepare(`SELECT * FROM ${tableName} WHERE contract_id = ? ORDER BY id ASC`).all(contractId) as any[];
    const existingIds = new Set(existingLines.map((line) => Number(line.id)));
    const preparedIdSet = new Set(preparedLines.filter((line) => line.id !== undefined).map((line) => Number(line.id)));

    for (const existingLine of existingLines) {
        const existingId = Number(existingLine.id);
        if (!preparedIdSet.has(existingId)) {
            if (Number(existingLine[executedField] || 0) > 0) {
                throw createHttpError(409, getDraftLineDeleteBlockedMessage(contractType));
            }
            db.prepare(`DELETE FROM ${tableName} WHERE id = ?`).run(existingId);
        }
    }

    for (const line of preparedLines) {
        if (line.id !== undefined && existingIds.has(Number(line.id))) {
            db.prepare(`
                UPDATE ${tableName}
                SET product_model_id = ?, product_name = ?, quantity = ?, unit_price = ?, amount = ?
                WHERE id = ? AND contract_id = ?
            `).run(
                line.product_model_id,
                line.product_name,
                line.quantity,
                line.unit_price,
                line.amount,
                line.id,
                contractId
            );
            continue;
        }

        const executedDefault = contractType === 'PURCHASE' ? 'delivered_quantity' : 'shipped_quantity';
        db.prepare(`
            INSERT INTO ${tableName} (contract_id, product_model_id, product_name, quantity, unit_price, amount, ${executedDefault})
            VALUES (?, ?, ?, ?, ?, ?, 0)
        `).run(
            contractId,
            line.product_model_id,
            line.product_name,
            line.quantity,
            line.unit_price,
            line.amount,
        );
    }
};

const computeDerivedContractTotal = (goodsAmount: number, adjustmentAmount: unknown) =>
    roundCurrencyAmount(goodsAmount + roundCurrencyAmount(adjustmentAmount || 0));

const normalizeContractSnapshotValue = (value: unknown): unknown => {
    if (value === undefined) return null;
    if (typeof value === 'number') return roundCurrencyAmount(value);
    if (typeof value === 'string' || typeof value === 'boolean' || value === null) return value;
    return JSON.stringify(value ?? null);
};

const getContractSnapshot = (contractType: ContractTypeCode, contractId: number) => {
    const contractTable = getContractTableName(contractType);
    const lineTable = getContractLineTableName(contractType);
    const contract = db.prepare(`SELECT * FROM ${contractTable} WHERE id = ?`).get(contractId) as any;
    if (!contract) return null;

    const lines = db.prepare(`SELECT * FROM ${lineTable} WHERE contract_id = ? ORDER BY id ASC`).all(contractId) as any[];
    const contractSnapshot = {
        ...contract,
        total_amount: roundCurrencyAmount(contract.total_amount || 0),
        goods_amount: roundCurrencyAmount(contract.goods_amount || 0),
        adjustment_amount: roundCurrencyAmount(contract.adjustment_amount || 0),
        audit_status: getContractAuditStatus(contract),
    };
    // 流程与版本的记账字段不进快照，避免每次版本都出现无意义的差异
    delete contractSnapshot.flow_id;
    delete contractSnapshot.current_version_no;
    delete contractSnapshot.last_changed_at;

    if (contractType === 'PURCHASE') {
        delete contractSnapshot.paid_amount;
        delete contractSnapshot.invoiced_amount;
        delete contractSnapshot.payment_progress_id;
    } else {
        delete contractSnapshot.received_amount;
        delete contractSnapshot.invoiced_amount;
        delete contractSnapshot.receivable_amount;
        delete contractSnapshot.pending_invoice_amount;
        delete contractSnapshot.receive_progress_id;
        delete contractSnapshot.invoice_progress_id;
    }

    return {
        contract: contractSnapshot,
        terms: financeService.snapshotTerms(contractType, contractId),
        lines: lines.map((line) => ({
            id: Number(line.id),
            contract_id: Number(line.contract_id),
            product_model_id: Number(line.product_model_id),
            product_name: line.product_name,
            quantity: Number(line.quantity || 0),
            unit_price: roundCurrencyAmount(line.unit_price || 0),
            amount: roundCurrencyAmount(line.amount || 0),
        })),
        captured_at: new Date().toISOString(),
    };
};

const computeContractSnapshotDiff = (previousSnapshot: any, currentSnapshot: any) => {
    if (!currentSnapshot) return null;

    if (!previousSnapshot) {
        return {
            summary: '初始版本',
            contract_changes: [],
            line_changes: {
                added: currentSnapshot.lines || [],
                removed: [],
                updated: [],
            },
        };
    }

    const prevContract = previousSnapshot.contract || {};
    const nextContract = currentSnapshot.contract || {};
    const contractFieldNames = Array.from(new Set([...Object.keys(prevContract), ...Object.keys(nextContract)]))
        .filter((field) => field !== 'id');

    const contractChanges = contractFieldNames
        .map((field) => {
            const before = normalizeContractSnapshotValue(prevContract[field]);
            const after = normalizeContractSnapshotValue(nextContract[field]);
            if (JSON.stringify(before) === JSON.stringify(after)) return null;
            return { field, before, after };
        })
        .filter(Boolean);

    const prevLines = new Map<number, any>((previousSnapshot.lines || []).map((line: any) => [Number(line.id), line]));
    const nextLines = new Map<number, any>((currentSnapshot.lines || []).map((line: any) => [Number(line.id), line]));

    const added: any[] = [];
    const removed: any[] = [];
    const updated: any[] = [];

    nextLines.forEach((line, id) => {
        if (!prevLines.has(id)) {
            added.push(line);
            return;
        }
        const prevLine = prevLines.get(id);
        const fieldNames = Array.from(new Set([...Object.keys(prevLine), ...Object.keys(line)])).filter((field) => field !== 'id');
        const lineChanges = fieldNames
            .map((field) => {
                const before = normalizeContractSnapshotValue(prevLine[field]);
                const after = normalizeContractSnapshotValue(line[field]);
                if (JSON.stringify(before) === JSON.stringify(after)) return null;
                return { field, before, after };
            })
            .filter(Boolean);
        if (lineChanges.length > 0) {
            updated.push({
                line_id: id,
                product_name: line.product_name || prevLine.product_name || '',
                changes: lineChanges,
            });
        }
    });

    prevLines.forEach((line, id) => {
        if (!nextLines.has(id)) {
            removed.push(line);
        }
    });

    // 款项变更（S3）：按款项 id 对比
    const prevTerms = new Map<number, any>((previousSnapshot.terms || []).map((t: any) => [Number(t.id), t]));
    const nextTerms = new Map<number, any>((currentSnapshot.terms || []).map((t: any) => [Number(t.id), t]));
    const termAdded: any[] = [];
    const termRemoved: any[] = [];
    const termUpdated: any[] = [];
    nextTerms.forEach((term, id) => {
        const prev = prevTerms.get(id);
        if (!prev) return termAdded.push(term);
        const changes = Object.keys(term)
            .filter((field) => field !== 'id' && field !== 'seq' && JSON.stringify(normalizeContractSnapshotValue(prev[field])) !== JSON.stringify(normalizeContractSnapshotValue(term[field])))
            .map((field) => ({ field, before: prev[field] ?? null, after: term[field] ?? null }));
        if (changes.length) termUpdated.push({ term_id: id, name: term.name, changes });
    });
    prevTerms.forEach((term, id) => {
        if (!nextTerms.has(id)) termRemoved.push(term);
    });
    const termCount = termAdded.length + termRemoved.length + termUpdated.length;

    return {
        summary: `合同字段变更 ${contractChanges.length} 项，明细新增 ${added.length} 条、删除 ${removed.length} 条、更新 ${updated.length} 条${termCount ? `，款项变更 ${termCount} 笔` : ''}`,
        contract_changes: contractChanges,
        line_changes: {
            added,
            removed,
            updated,
        },
        term_changes: { added: termAdded, removed: termRemoved, updated: termUpdated },
    };
};

const recordContractVersion = (
    contractType: ContractTypeCode,
    contractId: number,
    action: string,
    options: { reason?: string; changeRequestId?: number } = {}
) => {
    const snapshot = getContractSnapshot(contractType, contractId);
    if (!snapshot) return null;

    const previousVersion = db.prepare(`
        SELECT version_no, snapshot_json
        FROM contract_versions
        WHERE contract_type = ? AND contract_id = ?
        ORDER BY version_no DESC
        LIMIT 1
    `).get(contractType, contractId) as any;

    const previousSnapshot = previousVersion?.snapshot_json ? JSON.parse(previousVersion.snapshot_json) : null;
    const diff = computeContractSnapshotDiff(previousSnapshot, snapshot);
    const versionNo = Number(previousVersion?.version_no || 0) + 1;

    db.prepare(`
        INSERT INTO contract_versions (
            contract_type,
            contract_id,
            version_no,
            action,
            snapshot_json,
            diff_json,
            reason,
            operator,
            operator_id,
            change_request_id,
            created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
        contractType,
        contractId,
        versionNo,
        action,
        JSON.stringify(snapshot),
        diff ? JSON.stringify(diff) : null,
        options.reason || null,
        actorName(),
        actorId(),
        options.changeRequestId ?? null
    );
    db.prepare(`UPDATE ${getContractTableName(contractType)} SET current_version_no = ?, last_changed_at = ? WHERE id = ?`)
        .run(versionNo, new Date().toISOString(), contractId);

    return {
        version_no: versionNo,
        action,
        reason: options.reason || null,
        operator: actorName(),
        snapshot,
        diff,
    };
};

const listContractVersions = (contractType: ContractTypeCode, contractId: number) =>
    (db.prepare(`
        SELECT id, contract_type, contract_id, version_no, action, diff_json, reason, operator, created_at
        FROM contract_versions
        WHERE contract_type = ? AND contract_id = ?
        ORDER BY version_no DESC
    `).all(contractType, contractId) as any[]).map((row) => {
        const { diff_json, ...rest } = row;
        return {
            ...rest,
            diff: diff_json ? JSON.parse(diff_json) : null,
        };
    });

// --- SCHEMA INITIALIZATION & MIGRATION ---
const initSchema = () => {
    console.log('Initializing Database Schema...');
    
    // 1. System & Config Tables
    db.exec(`
        CREATE TABLE IF NOT EXISTS enum_types (
            code TEXT PRIMARY KEY,
            name TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS enum_items (
            type_code TEXT NOT NULL,
            id TEXT NOT NULL,
            label TEXT NOT NULL,
            color TEXT,
            PRIMARY KEY (type_code, id),
            FOREIGN KEY (type_code) REFERENCES enum_types(code) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS custom_field_definitions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL,
            key TEXT NOT NULL,
            label TEXT NOT NULL,
            field_type TEXT NOT NULL,
            options_code TEXT,
            required INTEGER DEFAULT 0,
            UNIQUE(entity_type, key)
        );
    `);

    // 2. Base Entities
    db.exec(`
        CREATE TABLE IF NOT EXISTS companies (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            company_type_name TEXT,
            type_code TEXT,
            contact_name TEXT,
            contact_phone TEXT,
            unified_social_credit_code TEXT,
            invoice_info TEXT,
            payment_info TEXT,
            custom_fields TEXT,
            address TEXT,
            notes TEXT,
            created_at TEXT
        );

        -- 旧表：终端客户曾是客户下的子记录。医院现在只在 companies（type_code='TERMINAL_CUSTOMER'）+ terminal_customer_links；
        -- 本表保留不删，只有启动迁移（migrate-terminal-customers.ts）读取
        CREATE TABLE IF NOT EXISTS terminal_customers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            contact_name TEXT,
            contact_phone TEXT,
            address TEXT,
            notes TEXT,
            created_at TEXT,
            FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
        );

        -- Terminal customer links (终端客户与客户的多对多关联表)
        -- Requirements: 2.3
        CREATE TABLE IF NOT EXISTS terminal_customer_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            terminal_customer_id INTEGER NOT NULL,
            customer_id INTEGER NOT NULL,
            is_primary INTEGER DEFAULT 0,
            created_at TEXT,
            FOREIGN KEY (terminal_customer_id) REFERENCES companies(id) ON DELETE CASCADE,
            FOREIGN KEY (customer_id) REFERENCES companies(id) ON DELETE CASCADE,
            UNIQUE(terminal_customer_id, customer_id)
        );

        CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            model_code TEXT UNIQUE,
            model_name TEXT NOT NULL,
            version TEXT,
            manufacturer TEXT,
            specs TEXT,
            description TEXT,
            material_attribute TEXT DEFAULT 'FINISHED',
            bom TEXT,
            standard_price REAL DEFAULT 0 -- NEW
        );
    `);

    // MIGRATION: Add standard_price if missing
    try { db.prepare("ALTER TABLE products ADD COLUMN standard_price REAL DEFAULT 0").run(); } catch(e) {}

    // MIGRATION: Add address field to companies for terminal customers
    // Requirements: 1.2 (终端客户地址字段)
    try { db.prepare("ALTER TABLE companies ADD COLUMN address TEXT").run(); } catch(e) {}
    // MIGRATION: Add notes field to companies
    try { db.prepare("ALTER TABLE companies ADD COLUMN notes TEXT").run(); } catch(e) {}
    // MIGRATION: Add created_at field to companies
    try { db.prepare("ALTER TABLE companies ADD COLUMN created_at TEXT").run(); } catch(e) {}

    // Create indexes for terminal_customer_links
    // Requirements: 2.3
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tcl_terminal ON terminal_customer_links(terminal_customer_id)"); } catch(e) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tcl_customer ON terminal_customer_links(customer_id)"); } catch(e) {}

    // 3. Contracts
    db.exec(`
        CREATE TABLE IF NOT EXISTS purchase_contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_no TEXT UNIQUE,
            supplier_id INTEGER,
            supplier_name TEXT,
            total_amount REAL,
            goods_amount REAL DEFAULT 0,
            adjustment_amount REAL DEFAULT 0,
            created_at TEXT,
            paid_amount REAL DEFAULT 0,
            invoiced_amount REAL DEFAULT 0,
            payment_progress_id TEXT,
            audit_status TEXT DEFAULT 'DRAFT',
            approved_at TEXT,
            approved_by TEXT,
            warranty_start_date TEXT,
            warranty_end_date TEXT,
            notes TEXT,
            custom_fields TEXT,
            FOREIGN KEY (supplier_id) REFERENCES companies(id)
        );

        CREATE TABLE IF NOT EXISTS sales_contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_no TEXT UNIQUE,
            customer_id INTEGER,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            sign_company_name TEXT,
            project_name TEXT,
            total_amount REAL,
            goods_amount REAL DEFAULT 0,
            adjustment_amount REAL DEFAULT 0,
            signed_date TEXT,
            warranty_start_date TEXT,
            warranty_end_date TEXT,
            received_amount REAL DEFAULT 0,
            invoiced_amount REAL DEFAULT 0,
            receivable_amount REAL DEFAULT 0,
            pending_invoice_amount REAL DEFAULT 0,
            receive_progress_id TEXT DEFAULT 'NOT_STARTED',
            invoice_progress_id TEXT DEFAULT 'NOT_STARTED',
            audit_status TEXT DEFAULT 'DRAFT',
            approved_at TEXT,
            approved_by TEXT,
            delivery_deadline TEXT,
            remarks TEXT,
            custom_fields TEXT,
            FOREIGN KEY (customer_id) REFERENCES companies(id)
        );

        CREATE TABLE IF NOT EXISTS contract_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER,
            contract_type TEXT, 
            operator TEXT,
            change_time TEXT,
            field_name TEXT,
            old_value TEXT,
            new_value TEXT,
            description TEXT
        );
    `);

    // MIGRATION: Add missing columns to sales_contracts
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_start_date TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_end_date TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN warranty_years REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_years REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN goods_amount REAL DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN adjustment_amount REAL DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN audit_status TEXT DEFAULT 'DRAFT'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN approved_at TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN approved_by TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN goods_amount REAL DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN adjustment_amount REAL DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN audit_status TEXT DEFAULT 'DRAFT'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN approved_at TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN approved_by TEXT").run(); } catch(e) {}

    // 4. Inventory & Devices
	    db.exec(`
	        CREATE TABLE IF NOT EXISTS devices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            serial_number TEXT UNIQUE NOT NULL,
            product_model_id INTEGER NOT NULL,
            model_name TEXT, 
            model_code TEXT,
            status_name TEXT DEFAULT '在库',
            status_id TEXT DEFAULT 'STOCK',
            location TEXT,
            current_company_name TEXT,
            install_date TEXT,
            warranty_end_date TEXT, -- NEW
            purchase_contract_id INTEGER,
            sales_contract_id INTEGER,
            custom_fields TEXT,
            FOREIGN KEY (product_model_id) REFERENCES products(id),
            FOREIGN KEY (purchase_contract_id) REFERENCES purchase_contracts(id),
            FOREIGN KEY (sales_contract_id) REFERENCES sales_contracts(id)
        );

	        CREATE TABLE IF NOT EXISTS stock_movements (
	            id INTEGER PRIMARY KEY AUTOINCREMENT,
	            product_model_id INTEGER,
            model_name TEXT,
            warehouse TEXT,
            movement_date TEXT,
            movement_type_id TEXT,
            movement_type_name TEXT,
            quantity INTEGER,

            -- Customer / terminal-customer dimensions
            company_id INTEGER,
            company_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,

	            contract_id INTEGER,
	            contract_type TEXT,
	            related_document_no TEXT, -- NEW
	            operator TEXT -- NEW
	        );

	        CREATE TABLE IF NOT EXISTS stock_documents (
	            id INTEGER PRIMARY KEY AUTOINCREMENT,
	            doc_no TEXT UNIQUE,
	            contract_id INTEGER,
	            contract_type TEXT,

	            -- Customer / terminal-customer dimensions
	            company_id INTEGER,
	            company_name TEXT,
	            terminal_customer_id INTEGER,
	            terminal_customer_name TEXT,

	            direction TEXT,
	            business_type TEXT,
	            warehouse TEXT,
	            movement_date TEXT,
	            total_quantity INTEGER,
	            remarks TEXT
	        );

            -- 单据行：记录每次入/出库对应的合同明细行与数量
            CREATE TABLE IF NOT EXISTS stock_document_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL,
                contract_line_id INTEGER,
                product_model_id INTEGER NOT NULL,
                product_name TEXT,
                warehouse TEXT,
                quantity INTEGER NOT NULL,
                FOREIGN KEY (document_id) REFERENCES stock_documents(id) ON DELETE CASCADE
            );

            -- SN 明细：用于追溯某个单据行对应的设备 SN（入库新建、出库引用）
            CREATE TABLE IF NOT EXISTS stock_document_line_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_line_id INTEGER NOT NULL,
                serial_number TEXT NOT NULL,
                FOREIGN KEY (document_line_id) REFERENCES stock_document_lines(id) ON DELETE CASCADE
            );
	    `);

	    // MIGRATION: Add new fields
	    try { db.prepare("ALTER TABLE devices ADD COLUMN warranty_end_date TEXT").run(); } catch(e) {}

	    // stock_movements: customer/terminal dimensions + traceability
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN company_id INTEGER").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN company_name TEXT").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN related_document_no TEXT").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_movements ADD COLUMN operator TEXT").run(); } catch(e) {}

	    // stock_documents: customer/terminal dimensions
	    try { db.prepare("ALTER TABLE stock_documents ADD COLUMN company_id INTEGER").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_documents ADD COLUMN company_name TEXT").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_documents ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
	    try { db.prepare("ALTER TABLE stock_documents ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}

    // 5. Service Modules
    db.exec(`
        CREATE TABLE IF NOT EXISTS repair_tickets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_no TEXT UNIQUE,
            device_id INTEGER,
            device_sn TEXT,
            product_name TEXT,
            customer_id INTEGER,
            customer_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            issue_description TEXT,
            status_id TEXT,
            status_name TEXT,
            created_at TEXT,
            technician TEXT,
            problem_category TEXT,
            fault_reason TEXT,
            solution TEXT,
            parts_replaced TEXT,
            repair_cost REAL,
            result_notes TEXT,
            custom_fields TEXT
        );

        CREATE TABLE IF NOT EXISTS return_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            rma_no TEXT UNIQUE,
            customer_id INTEGER,
            customer_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            device_sn TEXT,
            product_model_name TEXT,
            reason TEXT,
            type TEXT, 
            status TEXT, 
            created_at TEXT,
            inbound_date TEXT,
            inspection_result TEXT,
            replacement_sn TEXT,
            custom_fields TEXT
        );

        CREATE TABLE IF NOT EXISTS loan_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            loan_no TEXT UNIQUE,
            borrower_id INTEGER,
            borrower_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            start_date TEXT,
            due_date TEXT,
            return_date TEXT,
            status TEXT, 
            device_sn_list TEXT,
            device_model_names TEXT,
            purpose TEXT,
            custom_fields TEXT
        );

        CREATE TABLE IF NOT EXISTS one_time_purchases (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            record_no TEXT UNIQUE,
            project_name TEXT,
            consignee TEXT,
            address TEXT,
            expected_date TEXT,
            item_name TEXT,
            specification TEXT,
            unit TEXT,
            quantity INTEGER,
            unit_price REAL,
            amount REAL,
            notes TEXT
        );

        CREATE TABLE IF NOT EXISTS improvement_suggestions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_model_id INTEGER,
            product_model_name TEXT,
            customer_id INTEGER,
            customer_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            reporter TEXT,
            defect_desc TEXT,
            suggestion TEXT,
            status_id TEXT,
            created_at TEXT
        );
    `);

    // MIGRATION: Service modules - add terminal customer columns
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE loan_orders ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE loan_orders ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE improvement_suggestions ADD COLUMN terminal_customer_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE improvement_suggestions ADD COLUMN terminal_customer_name TEXT").run(); } catch(e) {}

    // 6. Contract Lines (合同明细行)
    db.exec(`
        CREATE TABLE IF NOT EXISTS purchase_contract_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER NOT NULL,
            product_model_id INTEGER NOT NULL,
            product_name TEXT,
            quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL,
            amount REAL,
            delivered_quantity INTEGER DEFAULT 0,
            FOREIGN KEY (contract_id) REFERENCES purchase_contracts(id),
            FOREIGN KEY (product_model_id) REFERENCES products(id)
        );

        CREATE TABLE IF NOT EXISTS sales_contract_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER NOT NULL,
            product_model_id INTEGER NOT NULL,
            product_name TEXT,
            quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL,
            amount REAL,
            shipped_quantity INTEGER DEFAULT 0,
            FOREIGN KEY (contract_id) REFERENCES sales_contracts(id),
            FOREIGN KEY (product_model_id) REFERENCES products(id)
        );
    `);

    // 7. Financial Records (财务记录)
    db.exec(`
        CREATE TABLE IF NOT EXISTS payment_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            payment_date TEXT NOT NULL,
            payment_method TEXT,
            bank_info TEXT,
            remarks TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (contract_id) REFERENCES purchase_contracts(id)
        );

        CREATE TABLE IF NOT EXISTS receipt_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            receipt_date TEXT NOT NULL,
            receipt_method TEXT,
            bank_info TEXT,
            remarks TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (contract_id) REFERENCES sales_contracts(id)
        );

        CREATE TABLE IF NOT EXISTS invoice_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_id INTEGER NOT NULL,
            contract_type TEXT NOT NULL,
            invoice_no TEXT NOT NULL,
            amount REAL NOT NULL,
            invoice_date TEXT NOT NULL,
            invoice_type TEXT,
            remarks TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS contract_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_type TEXT NOT NULL,
            contract_id INTEGER NOT NULL,
            version_no INTEGER NOT NULL,
            action TEXT NOT NULL,
            snapshot_json TEXT NOT NULL,
            diff_json TEXT,
            reason TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(contract_type, contract_id, version_no)
        );

        CREATE INDEX IF NOT EXISTS idx_contract_versions_lookup
        ON contract_versions (contract_type, contract_id, version_no DESC);
    `);

    // 8. Operation Logs (操作日志)
    db.exec(`
        CREATE TABLE IF NOT EXISTS operation_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL,
            entity_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            field_name TEXT,
            old_value TEXT,
            new_value TEXT,
            description TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
    `);

    // MIGRATION: Add new fields to repair_tickets if missing
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN problem_category TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN fault_reason TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN solution TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN parts_replaced TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN repair_cost REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE repair_tickets ADD COLUMN result_notes TEXT").run(); } catch(e) {}

    // MIGRATION: Add warranty fields to sales_contracts if missing
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_start_date TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_end_date TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE purchase_contracts ADD COLUMN warranty_years REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN warranty_years REAL").run(); } catch(e) {}
    // MIGRATION: Add financial progress fields to sales_contracts if missing
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN receive_progress_id TEXT DEFAULT 'NOT_STARTED'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE sales_contracts ADD COLUMN invoice_progress_id TEXT DEFAULT 'NOT_STARTED'").run(); } catch(e) {}
    // Ensure existing rows have sane defaults (in case columns existed without defaults)
    try { db.prepare("UPDATE purchase_contracts SET adjustment_amount = 0 WHERE adjustment_amount IS NULL").run(); } catch(e) {}
    try { db.prepare("UPDATE sales_contracts SET adjustment_amount = 0 WHERE adjustment_amount IS NULL").run(); } catch(e) {}
    try { db.prepare("UPDATE purchase_contracts SET audit_status = 'DRAFT' WHERE audit_status IS NULL OR audit_status = ''").run(); } catch(e) {}
    try { db.prepare("UPDATE sales_contracts SET audit_status = 'DRAFT' WHERE audit_status IS NULL OR audit_status = ''").run(); } catch(e) {}
    try { db.prepare("UPDATE purchase_contracts SET payment_progress_id='NOT_STARTED' WHERE payment_progress_id IS NULL").run(); } catch(e) {}
    try { db.prepare("UPDATE sales_contracts SET receive_progress_id='NOT_STARTED' WHERE receive_progress_id IS NULL").run(); } catch(e) {}
    try { db.prepare("UPDATE sales_contracts SET invoice_progress_id='NOT_STARTED' WHERE invoice_progress_id IS NULL").run(); } catch(e) {}

    // MIGRATION: Add dynamic column fields to custom_field_definitions
    // Requirements: 1.1, 1.3, 3.1, 4.1, 5.1, 6.1
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN show_in_list INTEGER DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN display_order INTEGER DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN sortable INTEGER DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN filterable INTEGER DEFAULT 0").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN condition_field TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN condition_value TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN column_width INTEGER").run(); } catch(e) {}

    // MIGRATION: Add display_locations and value_source fields to custom_field_definitions
    // Requirements: 1.1, 3.1 (自定义字段增强)
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN display_locations TEXT DEFAULT '[]'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN value_source TEXT DEFAULT 'INPUT'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN condition_rules TEXT DEFAULT '[]'").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN formula TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE custom_field_definitions ADD COLUMN default_value TEXT").run(); } catch(e) {}

    // 9. 出借合同和押金记录表 (Loan Contracts & Deposit Records)
    // Requirements: 4.1, 4.2, 6.1
    db.exec(`
        CREATE TABLE IF NOT EXISTS loan_contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            contract_no TEXT UNIQUE NOT NULL,
            customer_id INTEGER NOT NULL,
            customer_name TEXT,
            terminal_customer_id INTEGER,
            terminal_customer_name TEXT,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            deposit_amount REAL DEFAULT 0,
            deposit_status TEXT DEFAULT 'NONE',
            status TEXT DEFAULT 'DRAFT',
            terms TEXT,
            remarks TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            custom_fields TEXT,
            FOREIGN KEY (customer_id) REFERENCES companies(id),
            FOREIGN KEY (terminal_customer_id) REFERENCES companies(id)
        );

        CREATE TABLE IF NOT EXISTS deposit_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            loan_contract_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            amount REAL NOT NULL,
            record_date TEXT NOT NULL,
            payment_method TEXT,
            remarks TEXT,
            operator TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (loan_contract_id) REFERENCES loan_contracts(id) ON DELETE CASCADE
        );
    `);

    // MIGRATION: 扩展退货单表 (return_orders) 添加合同关联字段
    // Requirements: 1.4, 2.1
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN sales_contract_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN sales_contract_no TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN contract_line_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN return_quantity INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN unit_price REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN suggested_deduction REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN actual_deduction REAL").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE return_orders ADD COLUMN deduction_reason TEXT").run(); } catch(e) {}
    // 退货经库存账（backend/stock/returns.ts）：收货单、检验处理单、报废单、换货出库单；冲红收货时恢复的原销售合同与客户；取消
    for (const col of [
        'receive_doc_id INTEGER', 'receive_doc_no TEXT', 'target_warehouse_id INTEGER',
        'received_prev_sales_contract_id INTEGER', 'received_prev_company_name TEXT',
        'process_doc_id INTEGER', 'process_doc_no TEXT', 'scrap_order_id INTEGER',
        'replacement_doc_id INTEGER', 'replacement_doc_no TEXT', 'completed_at TEXT',
        'cancel_reason TEXT', 'cancelled_at TEXT',
    ]) {
        try { db.prepare(`ALTER TABLE return_orders ADD COLUMN ${col}`).run(); } catch(e) {}
    }

    // MIGRATION: 扩展借出单表 (loan_orders) 添加出借合同关联字段
    // Requirements: 5.4
    try { db.prepare("ALTER TABLE loan_orders ADD COLUMN loan_contract_id INTEGER").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE loan_orders ADD COLUMN loan_contract_no TEXT").run(); } catch(e) {}

    // Demo data seeding is destructive for real testing; enable explicitly when needed.
    // Set EMS_SEED_DEMO_DATA=1 to seed a fresh database with comprehensive demo records.
    if (process.env.EMS_SEED_DEMO_DATA === '1') {
        seedData();
    }

    try {
        const purchaseContracts = db.prepare('SELECT id FROM purchase_contracts').all() as Array<{ id: number }>;
        purchaseContracts.forEach((row) => syncPurchaseContractAggregates(Number(row.id)));
    } catch (e) {}
    try {
        const salesContracts = db.prepare('SELECT id FROM sales_contracts').all() as Array<{ id: number }>;
        salesContracts.forEach((row) => syncSalesContractAggregates(Number(row.id)));
    } catch (e) {}
};

const seedData = () => {
    try {
        const check = db.prepare('SELECT count(*) as c FROM companies').get() as any;
        if (check && check.c > 0) {
            console.log('Database already seeded.');
            return;
        }
    } catch (e) {
        console.log('Tables might not exist yet, proceeding to seed...');
    }

    console.log('Seeding Database with comprehensive demo data...');

    // 1. Enums (initial full set for brand-new databases)
    const enums = [
        { code: 'COMPANY_TYPE', name: '企业类型', items: [
            { id: 'SUPPLIER', label: '供应商', color: 'info' },
            { id: 'CUSTOMER', label: '客户', color: 'success' },
            { id: 'LOGISTICS', label: '物流商', color: 'warning' },
            { id: 'TERMINAL_CUSTOMER', label: '终端客户', color: 'info' }
        ]},
        { code: 'MATERIAL_ATTRIBUTE', name: '物料属性', items: [
            { id: 'FINISHED', label: '成品', color: 'info' },
            { id: 'PART', label: '零部件', color: 'neutral' }
        ]},
        { code: 'DEVICE_STATUS', name: '设备状态', items: [
            { id: 'STOCK', label: '在库', color: 'success' },
            { id: 'SOLD', label: '已售出', color: 'info' },
            { id: 'LOAN', label: '借出中', color: 'info' },
            { id: 'REPAIR', label: '维修中', color: 'warning' },
            { id: 'RMA', label: '退货待检', color: 'warning' },
            { id: 'SCRAP', label: '已报废', color: 'neutral' }
        ]},
        // 维修工单状态
        { code: 'REPAIR_STATUS', name: '维修状态', items: [
            { id: 'PENDING',    label: '待处理',  color: 'danger' },
            { id: 'PROCESSING', label: '维修中',  color: 'warning' },
            { id: 'COMPLETED',  label: '已完成',  color: 'success' }
        ]},
        // 维修问题分类
        { code: 'REPAIR_CATEGORY', name: '问题分类', items: [
            { id: 'HARDWARE',      label: '硬件故障',  color: 'danger' },
            { id: 'SOFTWARE',      label: '软件问题',  color: 'info' },
            { id: 'HUMAN_DAMAGE',  label: '人为损坏',  color: 'warning' },
            { id: 'OTHER',         label: '其他',      color: 'neutral' }
        ]},
        // 退货类型 & 状态
        { code: 'RETURN_TYPE', name: '退货类型', items: [
            { id: 'REFUND',      label: '退款',     color: 'warning' },
            { id: 'REPLACEMENT', label: '换货补发', color: 'info' }
        ]},
        { code: 'RETURN_STATUS', name: '退货状态', items: [
            { id: 'PENDING',   label: '待处理', color: 'warning' },
            { id: 'RECEIVED',  label: '已收货待检', color: 'info' },
            { id: 'COMPLETED', label: '已完成', color: 'success' },
            { id: 'CANCELLED', label: '已取消', color: 'neutral' }
        ]},
        // 借出状态
        { code: 'LOAN_STATUS', name: '借出状态', items: [
            { id: 'ACTIVE',   label: '借出中', color: 'info' },
            { id: 'RETURNED', label: '已结单', color: 'neutral' },
            { id: 'OVERDUE',  label: '已逾期', color: 'danger' }
        ]},
        // 改进建议状态
        { code: 'IMPROVEMENT_STATUS', name: '改进建议状态', items: [
            { id: 'PENDING',     label: '待评估', color: 'warning' },
            { id: 'ACCEPTED',    label: '采纳',   color: 'info' },
            { id: 'REJECTED',    label: '已驳回', color: 'danger' },
            { id: 'IMPLEMENTED', label: '已落实', color: 'success' }
        ]},
        // 出入库类型
        { code: 'STOCK_MOVEMENT_TYPE', name: '出入库类型', items: [
            { id: 'PURCHASE_IN',  label: '采购入库', color: 'success' },
            { id: 'SALES_OUT',    label: '销售出库', color: 'info' },
            { id: 'REPAIR_OUT',   label: '维修出库', color: 'warning' },
            { id: 'REPAIR_IN',    label: '维修归还', color: 'success' },
            { id: 'RETURN_IN',    label: '退货入库', color: 'warning' },
            { id: 'SCRAP_OUT',    label: '报废出库', color: 'neutral' },
            { id: 'REPLACE_OUT',  label: '换货出库', color: 'info' },
            { id: 'LOAN_OUT',     label: '借出出库', color: 'info' },
            { id: 'LOAN_RETURN',  label: '归还入库', color: 'success' }
        ]},
        // 合同类型
        { code: 'CONTRACT_TYPE', name: '合同类型', items: [
            { id: 'PURCHASE', label: '采购合同', color: 'info' },
            { id: 'SALES',    label: '销售合同', color: 'info' }
        ]},
        // 付款 / 开票 / 收款 / 发运进度（预留，前端可按需使用）
        { code: 'PAYMENT_PROGRESS', name: '付款进度', items: [
            { id: 'NOT_STARTED', label: '未付款',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分付款', color: 'warning' },
            { id: 'COMPLETED',   label: '已结清',   color: 'success' }
        ]},
        { code: 'INVOICE_PROGRESS', name: '开票进度', items: [
            { id: 'NOT_STARTED', label: '未开票',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分开票', color: 'warning' },
            { id: 'COMPLETED',   label: '开票完成', color: 'success' }
        ]},
        { code: 'RECEIVE_PROGRESS', name: '收款进度', items: [
            { id: 'NOT_STARTED', label: '未收款',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分收款', color: 'warning' },
            { id: 'COMPLETED',   label: '已收齐',   color: 'success' }
        ]},
        { code: 'SHIPMENT_STATUS', name: '发运状态', items: [
            { id: 'NOT_SHIPPED', label: '未发货',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分发货', color: 'warning' },
            { id: 'COMPLETED',   label: '发货完成', color: 'success' }
        ]}
    ];

    const insType = db.prepare('INSERT INTO enum_types (code, name) VALUES (?, ?)');
    const insItem = db.prepare('INSERT INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)');
    
    db.transaction(() => {
        enums.forEach(e => {
            try {
                insType.run(e.code, e.name);
                e.items.forEach(i => insItem.run(e.code, i.id, i.label, i.color));
            } catch (err) {} 
        });
    })();

    // 2. Companies
    const insComp = db.prepare(`INSERT INTO companies (name, company_type_name, type_code, contact_name, contact_phone, unified_social_credit_code, invoice_info) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const supplier = insComp.run('深蓝科技硬件供应有限公司', 'SUPPLIER', 'SUPPLIER', '王强', '13812345678', '91310000MA1G', '开户行：招商银行深圳分行');
    const customer1 = insComp.run('云图数据中心', 'CUSTOMER', 'CUSTOMER', '刘总', '13987654321', '91110000MA5H', '开户行：中国银行北京分行');
    
    // 3. Products (With Price)
    const insProd = db.prepare(`INSERT INTO products (model_name, model_code, material_attribute, manufacturer, specs, version, standard_price) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const pServer = insProd.run('高性能计算服务器 R760', 'SRV-R760', 'FINISHED', 'Dell', '2x Xeon, 256GB RAM', 'v2.0', 35000);
    const pSwitch = insProd.run('万兆核心交换机', 'SW-10G-48P', 'FINISHED', 'Huawei', '48 Port 10G SFP+', 'v1.5', 12000);

    // 4. Purchase Contract
    const insPur = db.prepare(`INSERT INTO purchase_contracts (contract_no, supplier_id, supplier_name, total_amount, created_at, paid_amount, custom_fields) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const pur1 = insPur.run('PO-20231001-001', supplier.lastInsertRowid, '深蓝科技硬件供应有限公司', 850000, '2023-10-01', 300000, '{}');

    // 5. Devices (With Warranty)
    const insDev = db.prepare(`
        INSERT INTO devices (serial_number, product_model_id, model_name, model_code, status_name, status_id, location, install_date, warranty_end_date, purchase_contract_id, custom_fields) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 25 Servers for pagination demo
    for(let i=1; i<=25; i++) {
        const installDate = '2023-10-05';
        // 3 Year Warranty
        const warrantyEnd = '2026-10-05'; 
        
        insDev.run(
            `SN-SRV-${1000+i}`, 
            pServer.lastInsertRowid, '高性能计算服务器 R760', 'SRV-R760', 
            '在库', 'STOCK', '主仓库-A区', installDate, warrantyEnd,
            pur1.lastInsertRowid, JSON.stringify({ mac_address: `00:11:22:33:44:${i.toString().padStart(2, '0')}` })
        );
    }
    
    // 6. Log Initial Movement (Simulated)
    const insMov = db.prepare(`
        INSERT INTO stock_movements (product_model_id, model_name, warehouse, movement_date, movement_type_id, movement_type_name, quantity, contract_id, contract_type, related_document_no, operator)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insMov.run(pServer.lastInsertRowid, '高性能计算服务器 R760', '主仓库-A区', '2023-10-05', 'PURCHASE_IN', '采购入库', 25, pur1.lastInsertRowid, 'PURCHASE', 'PO-20231001-001', 'System');

    console.log('Seed Data Complete.');
};

// Ensure new enums are present even if database was seeded before enums were extended
const ensureEnumSeed = () => {
    console.log('Ensuring enum dictionary is up to date...');
    const enums = [
        { code: 'COMPANY_TYPE', name: '企业类型', items: [
            { id: 'SUPPLIER', label: '供应商', color: 'info' },
            { id: 'CUSTOMER', label: '客户', color: 'success' },
            { id: 'LOGISTICS', label: '物流商', color: 'warning' },
            { id: 'TERMINAL_CUSTOMER', label: '终端客户', color: 'info' }
        ]},
        { code: 'MATERIAL_ATTRIBUTE', name: '物料属性', items: [
            { id: 'FINISHED', label: '成品', color: 'info' },
            { id: 'PART', label: '零部件', color: 'neutral' }
        ]},
        { code: 'DEVICE_STATUS', name: '设备状态', items: [
            { id: 'STOCK', label: '在库', color: 'success' },
            { id: 'SOLD', label: '已售出', color: 'info' },
            { id: 'LOAN', label: '借出中', color: 'info' },
            { id: 'REPAIR', label: '维修中', color: 'warning' },
            { id: 'RMA', label: '退货待检', color: 'warning' },
            { id: 'SCRAP', label: '已报废', color: 'neutral' }
        ]},
        { code: 'REPAIR_STATUS', name: '维修状态', items: [
            { id: 'PENDING',    label: '待处理',  color: 'danger' },
            { id: 'PROCESSING', label: '维修中',  color: 'warning' },
            { id: 'COMPLETED',  label: '已完成',  color: 'success' }
        ]},
        // 维修问题分类
        { code: 'REPAIR_CATEGORY', name: '问题分类', items: [
            { id: 'HARDWARE',      label: '硬件故障',  color: 'danger' },
            { id: 'SOFTWARE',      label: '软件问题',  color: 'info' },
            { id: 'HUMAN_DAMAGE',  label: '人为损坏',  color: 'warning' },
            { id: 'OTHER',         label: '其他',      color: 'neutral' }
        ]},
        { code: 'RETURN_TYPE', name: '退货类型', items: [
            { id: 'REFUND',      label: '退款',     color: 'warning' },
            { id: 'REPLACEMENT', label: '换货补发', color: 'info' }
        ]},
        { code: 'RETURN_STATUS', name: '退货状态', items: [
            { id: 'PENDING',   label: '待处理', color: 'warning' },
            { id: 'RECEIVED',  label: '已收货待检', color: 'info' },
            { id: 'COMPLETED', label: '已完成', color: 'success' },
            { id: 'CANCELLED', label: '已取消', color: 'neutral' }
        ]},
        { code: 'LOAN_STATUS', name: '借出状态', items: [
            { id: 'ACTIVE',   label: '借出中', color: 'info' },
            { id: 'RETURNED', label: '已结单', color: 'neutral' },
            { id: 'OVERDUE',  label: '已逾期', color: 'danger' }
        ]},
        { code: 'IMPROVEMENT_STATUS', name: '改进建议状态', items: [
            { id: 'PENDING',     label: '待评估', color: 'warning' },
            { id: 'ACCEPTED',    label: '采纳',   color: 'info' },
            { id: 'REJECTED',    label: '已驳回', color: 'danger' },
            { id: 'IMPLEMENTED', label: '已落实', color: 'success' }
        ]},
        { code: 'STOCK_MOVEMENT_TYPE', name: '出入库类型', items: [
            { id: 'PURCHASE_IN',  label: '采购入库', color: 'success' },
            { id: 'SALES_OUT',    label: '销售出库', color: 'info' },
            { id: 'REPAIR_OUT',   label: '维修出库', color: 'warning' },
            { id: 'REPAIR_IN',    label: '维修归还', color: 'success' },
            { id: 'RETURN_IN',    label: '退货入库', color: 'warning' },
            { id: 'SCRAP_OUT',    label: '报废出库', color: 'neutral' },
            { id: 'REPLACE_OUT',  label: '换货出库', color: 'info' },
            { id: 'LOAN_OUT',     label: '借出出库', color: 'info' },
            { id: 'LOAN_RETURN',  label: '归还入库', color: 'success' }
        ]},
        { code: 'CONTRACT_TYPE', name: '合同类型', items: [
            { id: 'PURCHASE', label: '采购合同', color: 'info' },
            { id: 'SALES',    label: '销售合同', color: 'info' }
        ]},
        { code: 'PAYMENT_PROGRESS', name: '付款进度', items: [
            { id: 'NOT_STARTED', label: '未付款',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分付款', color: 'warning' },
            { id: 'COMPLETED',   label: '已结清',   color: 'success' }
        ]},
        { code: 'INVOICE_PROGRESS', name: '开票进度', items: [
            { id: 'NOT_STARTED', label: '未开票',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分开票', color: 'warning' },
            { id: 'COMPLETED',   label: '开票完成', color: 'success' }
        ]},
        { code: 'RECEIVE_PROGRESS', name: '收款进度', items: [
            { id: 'NOT_STARTED', label: '未收款',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分收款', color: 'warning' },
            { id: 'COMPLETED',   label: '已收齐',   color: 'success' }
        ]},
        { code: 'SHIPMENT_STATUS', name: '发运状态', items: [
            { id: 'NOT_SHIPPED', label: '未发货',   color: 'neutral' },
            { id: 'PARTIAL',     label: '部分发货', color: 'warning' },
            { id: 'COMPLETED',   label: '发货完成', color: 'success' }
        ]}
    ];

    const insType = db.prepare('INSERT OR IGNORE INTO enum_types (code, name) VALUES (?, ?)');
    const insItem = db.prepare('INSERT OR IGNORE INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)');

    db.transaction(() => {
        enums.forEach(e => {
            insType.run(e.code, e.name);
            e.items.forEach(i => insItem.run(e.code, i.id, i.label, i.color));
        });
    })();
};

initSchema();
initAuthSchema(db);
initFlowSchema(db);
initFinanceSchema(db);
initNotifySchema(db);
// 仓库与库位、数量余额、预留、验收、调拨、领用、报废、盘点、确认环节（S5）
initWarehouseSchema(db);
// 现场运维（S6）：运维档案、验收、巡查养护、院方确认、维修时限、培训、SPD 核查、月报
initSiteSchema(db);
// 医院（终端客户）只在 companies：出借合同外键改指 companies；旧表 terminal_customers 还有未迁移的行时迁移一次（幂等）
unifyTerminalCustomers(db);
// 全局唯一自动编码序列表与注册表（幂等回填历史编码）
initCodeGenSchema(db);
// 款项、分摊（S3）；在合同快照、流程事实、收付款登记中使用
const financeService = new FinanceService(db);
// 通知中心（S4）：消费 domain_events，写消息中心并推送
const notifyService = new NotifyService(db);
const qrSecret = () => process.env.EMS_QR_SECRET || notifyService.setting('qr_secret');
ensureEnumSeed();

// --- HELPERS ---
const logContractChange = (contractId: number, type: 'PURCHASE' | 'SALES', oldObj: any, newObj: any) => {
    // 财务金额不允许在合同编辑时手工修改，只能通过“财务登记子域”累加生成
    let fieldsToCheck = ['total_amount', 'adjustment_amount', 'warranty_start_date', 'warranty_end_date'];
    if (type === 'SALES') {
        fieldsToCheck = ['total_amount', 'adjustment_amount', 'pending_invoice_amount', 'project_name', 'delivery_deadline', 'warranty_start_date', 'warranty_end_date'];
    }

    const time = new Date().toISOString();
    fieldsToCheck.forEach(field => {
        if (newObj[field] !== undefined && String(oldObj[field]) !== String(newObj[field])) {
            db.prepare(`
                INSERT INTO contract_logs (contract_id, contract_type, operator, operator_id, change_time, field_name, old_value, new_value, description)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                contractId, type, actorName(), actorId(), time, 
                field, String(oldObj[field] || ''), String(newObj[field]), 
                '信息变更'
            );
        }
    });
};

/** 列表附带发起人、合同负责人姓名 */
const attachUserNames = <T extends { created_by_id?: number | null; owner_id?: number | null }>(rows: T[]) => {
    const names = new Map((db.prepare('SELECT id, display_name FROM users').all() as any[]).map((u) => [u.id as number, u.display_name as string]));
    return rows.map((row) => ({
        ...row,
        created_by_name: row.created_by_id ? names.get(row.created_by_id) ?? null : null,
        owner_name: row.owner_id ? names.get(row.owner_id) ?? null : null,
    }));
};

const generateDocNo = (prefix: string) => {
    const now = new Date();
    // YYYYMMDDHHMMSSmmm (UTC) + 6 random digits to avoid same-ms collisions
    const ts = now.toISOString().replace(/[-T:\.Z]/g, '');
    const rand = Math.floor(Math.random() * 1_000_000).toString().padStart(6, '0');
    return `${prefix}-${ts}-${rand}`;
};

// Helper to log movement
const createMovement = (
    model_id: number,
    model_name: string,
    warehouse: string,
    type_id: string,
    type_name: string,
    qty: number,
    docNo?: string,
    contractId?: number | null,
    contractType?: 'PURCHASE' | 'SALES' | null,
    companyId?: number | null,
    companyName?: string | null,
    terminalCustomerId?: number | null,
    terminalCustomerName?: string | null
) => {
    try {
        db.prepare(`
            INSERT INTO stock_movements (
                product_model_id,
                model_name,
                warehouse,
                movement_date,
                movement_type_id,
                movement_type_name,
                quantity,
                company_id,
                company_name,
                terminal_customer_id,
                terminal_customer_name,
                contract_id,
                contract_type,
                related_document_no,
                operator,
                operator_id
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            model_id,
            model_name,
            warehouse,
            new Date().toISOString().split('T')[0],
            type_id,
            type_name,
            qty,
            companyId || null,
            companyName || null,
            terminalCustomerId || null,
            terminalCustomerName || null,
            contractId || null,
            contractType || null,
            docNo || '',
            actorName(),
            actorId()
        );
    } catch(e) { console.error("Movement Log Error", e); }
};

// Helpers: customer/terminal customer lookups
const getCustomerCompany = (companyId: number): { id: number; name: string } | null => {
    const row = db.prepare('SELECT id, name, type_code FROM companies WHERE id=?').get(companyId) as any;
    if (!row) return null;
    if (String(row.type_code || '').toUpperCase() !== 'CUSTOMER') return null;
    return { id: Number(row.id), name: String(row.name || '') };
};

const getTerminalCustomerOfCompany = (
    companyId: number,
    terminalCustomerId: number
): { id: number; company_id: number; name: string } | null => {
    // 医院只有一个来源：companies（type_code='TERMINAL_CUSTOMER'），经 terminal_customer_links 关联客户
    const tc = db.prepare(`SELECT id, name FROM companies WHERE id=? AND type_code='TERMINAL_CUSTOMER'`).get(terminalCustomerId) as any;
    if (!tc) return null;
    const link = db.prepare(
        'SELECT id FROM terminal_customer_links WHERE terminal_customer_id=? AND customer_id=?'
    ).get(terminalCustomerId, companyId) as any;
    if (!link) return null;
    return { id: Number(tc.id), company_id: Number(companyId), name: String(tc.name || '') };
};

// ============================================
// 操作日志工具函数
// ============================================

// 操作类型定义
type OperationAction = 
    | 'CREATE'           // 创建
    | 'UPDATE'           // 更新
    | 'DELETE'           // 删除
    | 'PAYMENT'          // 付款
    | 'RECEIPT'          // 收款
    | 'INVOICE_IN'       // 到票（采购）
    | 'INVOICE_OUT'      // 开票（销售）
    | 'STATUS_CHANGE'    // 状态变更
    | 'INBOUND'          // 入库
    | 'OUTBOUND'         // 出库
    | 'REOPEN';          // 重新打开（维修工单）

// 实体类型定义
type EntityType = 
    | 'PURCHASE_CONTRACT'
    | 'SALES_CONTRACT'
    | 'DEVICE'
    | 'REPAIR_TICKET';

/**
 * 创建操作日志记录
 * Property 7: 操作自动留痕
 * *For any* 付款、收款、到票、开票操作或合同关键字段变更，系统应自动创建包含操作时间、操作人、操作类型的日志记录
 * 
 * @param entityType - 实体类型 (PURCHASE_CONTRACT, SALES_CONTRACT, DEVICE, REPAIR_TICKET)
 * @param entityId - 实体ID
 * @param action - 操作类型
 * @param description - 操作描述
 * @param operator - 操作人
 * @param fieldName - 变更字段名（可选）
 * @param oldValue - 旧值（可选）
 * @param newValue - 新值（可选）
 */
const createOperationLog = (
    entityType: EntityType,
    entityId: number,
    action: OperationAction,
    description: string,
    fieldName?: string,
    oldValue?: string,
    newValue?: string
): number => {
    try {
        const info = db.prepare(`
            INSERT INTO operation_logs (
                entity_type,
                entity_id,
                action,
                field_name,
                old_value,
                new_value,
                description,
                operator,
                operator_id,
                created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        `).run(
            entityType,
            entityId,
            action,
            fieldName || null,
            oldValue || null,
            newValue || null,
            description,
            actorName(),
            actorId()
        );
        return info.lastInsertRowid as number;
    } catch (e) {
        console.error('Operation Log Error:', e);
        return -1;
    }
};

/**
 * 记录财务操作日志
 * 用于付款、收款、到票、开票等财务操作
 */
const logFinancialOperation = (
    entityType: EntityType,
    entityId: number,
    action: OperationAction,
    amount: number,
    additionalInfo?: string
): number => {
    const actionLabels: Record<OperationAction, string> = {
        'CREATE': '创建',
        'UPDATE': '更新',
        'DELETE': '删除',
        'PAYMENT': '付款',
        'RECEIPT': '收款',
        'INVOICE_IN': '到票',
        'INVOICE_OUT': '开票',
        'STATUS_CHANGE': '状态变更',
        'INBOUND': '入库',
        'OUTBOUND': '出库',
        'REOPEN': '重新打开'
    };
    
    const label = actionLabels[action] || action;
    const description = additionalInfo 
        ? `${label} ¥${amount.toFixed(2)}，${additionalInfo}`
        : `${label} ¥${amount.toFixed(2)}`;
    
    return createOperationLog(
        entityType,
        entityId,
        action,
        description,
        'amount',
        undefined,
        String(amount)
    );
};

/**
 * 记录合同字段变更日志
 * 用于记录合同关键字段的变更
 */
const logContractFieldChange = (
    entityType: EntityType,
    entityId: number,
    fieldName: string,
    oldValue: any,
    newValue: any
): number => {
    const fieldLabels: Record<string, string> = {
        'total_amount': '合同总额',
        'adjustment_amount': '调整金额',
        'paid_amount': '已付款金额',
        'received_amount': '已收款金额',
        'invoiced_amount': '已开票金额',
        'audit_status': '审核状态',
        'project_name': '项目名称',
        'delivery_deadline': '交付期限',
        'warranty_years': '维保期限（年）',
        'warranty_start_date': '维保开始日期',
        'warranty_end_date': '维保结束日期',
        'status': '状态',
        'notes': '备注',
        'remarks': '备注'
    };
    
    const label = fieldLabels[fieldName] || fieldName;
    const description = `${label}变更: ${oldValue || '(空)'} → ${newValue || '(空)'}`;
    
    return createOperationLog(
        entityType,
        entityId,
        'UPDATE',
        description,
        fieldName,
        String(oldValue || ''),
        String(newValue || '')
    );
};

/**
 * 记录设备状态变更日志
 */
const logDeviceStatusChange = (
    deviceId: number,
    oldStatus: string,
    newStatus: string,
    reason: string,
    relatedDocNo?: string
): number => {
    const description = relatedDocNo 
        ? `设备状态变更: ${oldStatus} → ${newStatus}，原因: ${reason}，关联单据: ${relatedDocNo}`
        : `设备状态变更: ${oldStatus} → ${newStatus}，原因: ${reason}`;
    
    return createOperationLog(
        'DEVICE',
        deviceId,
        'STATUS_CHANGE',
        description,
        'status',
        oldStatus,
        newStatus
    );
};

// --- ROUTE HANDLERS ---

// 1. COMPANIES
app.get('/api/companies', (req, res) => {
    const companyTypeItems = db.prepare(`
        SELECT id, label
        FROM enum_items
        WHERE type_code = ?
    `).all('COMPANY_TYPE') as Array<{ id: string; label: string }>;
    const rows = db.prepare('SELECT * FROM companies ORDER BY id DESC').all();
    
    // 为终端客户类型附带关联客户信息 - Requirements: 1.2
    const result = rows.map((r: any) => {
        const company = {
            ...r,
            company_type_name: getCompanyTypeLabel(r, companyTypeItems) || null,
            custom_fields: JSON.parse(r.custom_fields || '{}')
        };
        
        // 如果是终端客户类型，查询关联客户信息
        if (r.type_code === 'TERMINAL_CUSTOMER') {
            const linkedCustomers = db.prepare(`
                SELECT 
                    tcl.customer_id,
                    c.name as customer_name,
                    tcl.is_primary
                FROM terminal_customer_links tcl
                JOIN companies c ON tcl.customer_id = c.id
                WHERE tcl.terminal_customer_id = ?
                ORDER BY tcl.is_primary DESC, c.name ASC
            `).all(r.id) as any[];
            
            company.linked_customers = linkedCustomers.map((lc: any) => ({
                customer_id: lc.customer_id,
                customer_name: lc.customer_name,
                is_primary: lc.is_primary === 1
            }));
            
            // 设置主关联客户名称便于列表显示
            const primaryCustomer = linkedCustomers.find((lc: any) => lc.is_primary === 1);
            if (primaryCustomer) {
                company.primary_customer_name = primaryCustomer.customer_name;
            }
        }
        
        return company;
    });
    
    res.json(result);
});
app.post('/api/companies', (req, res) => {
    const { name, type_code, contact_name, contact_phone, unified_social_credit_code, invoice_info, payment_info, custom_fields, address, notes, linked_customer_ids, primary_customer_id } = req.body;
    const today = new Date().toISOString().split('T')[0];

    const companyName = String(name || '').trim();
    if (!companyName) return res.status(400).json({ error: '公司名称必填' });

    const linkedIds = Array.isArray(linked_customer_ids)
        ? Array.from(new Set(linked_customer_ids.map((v: any) => Number(v)).filter((v: any) => Number.isInteger(v) && v > 0)))
        : [];
    
    // 终端客户类型验证 - Requirements: 2.1, 2.2
    if (type_code === 'TERMINAL_CUSTOMER') {
        if (!linked_customer_ids || !Array.isArray(linked_customer_ids) || linked_customer_ids.length === 0) {
            return res.status(400).json({ error: '请至少选择一个关联客户' });
        }
        if (linkedIds.length === 0) {
            return res.status(400).json({ error: '请至少选择一个关联客户' });
        }
        // 验证关联客户是否存在且类型为客户
        for (const customerId of linkedIds) {
            const customer = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(customerId) as any;
            if (!customer) {
                return res.status(400).json({ error: `关联客户不存在: ID=${customerId}` });
            }
            if (customer.type_code !== 'CUSTOMER') {
                return res.status(400).json({ error: '关联客户类型错误' });
            }
        }
        // 验证主关联客户
        const effectivePrimaryId = Number(primary_customer_id) || linkedIds[0];
        if (!linkedIds.includes(effectivePrimaryId)) {
            return res.status(400).json({ error: '主关联客户必须在关联客户列表中' });
        }
    }
    
    // Fallback: if enum lookup fails for any reason, fall back to raw type_code
    let company_type_name = type_code;
    try {
        const typeLabel = db.prepare('SELECT label FROM enum_items WHERE type_code=? AND id=?').get('COMPANY_TYPE', type_code) as any;
        if (typeLabel && typeLabel.label) company_type_name = typeLabel.label;
    } catch (e) {
        console.error('Company type enum lookup failed, falling back to type_code:', e);
    }

    const createTx = db.transaction(() => {
        const info = db.prepare(`
            INSERT INTO companies (
                name,
                company_type_name,
                type_code,
                contact_name,
                contact_phone,
                unified_social_credit_code,
                invoice_info,
                payment_info,
                custom_fields,
                address,
                notes,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            companyName,
            company_type_name,
            type_code,
            contact_name || null,
            contact_phone || null,
            unified_social_credit_code || null,
            invoice_info || null,
            payment_info || null,
            JSON.stringify(custom_fields || {}),
            address || null,
            notes || null,
            today
        );

        const newCompanyId = Number(info.lastInsertRowid);

        // 终端客户类型：创建关联表记录 - Requirements: 2.3
        if (type_code === 'TERMINAL_CUSTOMER') {
            const effectivePrimaryId = Number(primary_customer_id) || linkedIds[0];
            const insertLink = db.prepare(`
                INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
                VALUES (?, ?, ?, ?)
            `);
            
            for (const customerId of linkedIds) {
                insertLink.run(newCompanyId, customerId, customerId === effectivePrimaryId ? 1 : 0, today);
            }
        }

        return newCompanyId;
    });

    try {
        const newCompanyId = createTx();
        res.json({ id: newCompanyId });
    } catch (e: any) {
        console.error('创建合作伙伴失败', e);
        res.status(500).json({ error: '创建合作伙伴失败' });
    }
});
app.put('/api/companies/:id', (req, res) => {
    const { id } = req.params;
    const { name, type_code, contact_name, contact_phone, unified_social_credit_code, invoice_info, payment_info, custom_fields, address, notes, linked_customer_ids, primary_customer_id } = req.body;
    const companyName = String(name || '').trim();
    if (!companyName) return res.status(400).json({ error: '公司名称必填' });

    const linkedIds = Array.isArray(linked_customer_ids)
        ? Array.from(new Set(linked_customer_ids.map((v: any) => Number(v)).filter((v: any) => Number.isInteger(v) && v > 0)))
        : [];
    
    // 获取现有公司信息
    const existingCompany = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(id) as any;
    if (!existingCompany) {
        return res.status(404).json({ error: '合作伙伴不存在' });
    }
    
    // 终端客户类型验证 - Requirements: 1.5, 2.5
    if (existingCompany.type_code === 'TERMINAL_CUSTOMER' || type_code === 'TERMINAL_CUSTOMER') {
        if (!linked_customer_ids || !Array.isArray(linked_customer_ids) || linked_customer_ids.length === 0) {
            return res.status(400).json({ error: '终端客户必须保留至少一个关联客户' });
        }
        if (linkedIds.length === 0) {
            return res.status(400).json({ error: '终端客户必须保留至少一个关联客户' });
        }
        // 验证关联客户是否存在且类型为客户
        for (const customerId of linkedIds) {
            const customer = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(customerId) as any;
            if (!customer) {
                return res.status(400).json({ error: `关联客户不存在: ID=${customerId}` });
            }
            if (customer.type_code !== 'CUSTOMER') {
                return res.status(400).json({ error: '关联客户类型错误' });
            }
        }
        // 验证主关联客户
        const effectivePrimaryId = Number(primary_customer_id) || linkedIds[0];
        if (!linkedIds.includes(effectivePrimaryId)) {
            return res.status(400).json({ error: '主关联客户必须在关联客户列表中' });
        }
    }
    
    let company_type_name = type_code;
    try {
        const typeLabel = db.prepare('SELECT label FROM enum_items WHERE type_code=? AND id=?').get('COMPANY_TYPE', type_code) as any;
        if (typeLabel && typeLabel.label) company_type_name = typeLabel.label;
    } catch (e) {
        console.error('Company type enum lookup failed on update, falling back to type_code:', e);
    }

    const updateTx = db.transaction(() => {
        db.prepare(`
            UPDATE companies SET
                name=?,
                company_type_name=?,
                type_code=?,
                contact_name=?,
                contact_phone=?,
                unified_social_credit_code=?,
                invoice_info=?,
                payment_info=?,
                custom_fields=?,
                address=?,
                notes=?
            WHERE id=?
        `).run(
            companyName,
            company_type_name,
            type_code,
            contact_name || null,
            contact_phone || null,
            unified_social_credit_code || null,
            invoice_info || null,
            payment_info || null,
            JSON.stringify(custom_fields || {}),
            address || null,
            notes || null,
            id
        );
        
        // 终端客户类型：同步更新关联表 - Requirements: 1.5
        if (existingCompany.type_code === 'TERMINAL_CUSTOMER' || type_code === 'TERMINAL_CUSTOMER') {
            const effectivePrimaryId = Number(primary_customer_id) || linkedIds[0];
            const today = new Date().toISOString().split('T')[0];

            // 删除现有关联
            db.prepare('DELETE FROM terminal_customer_links WHERE terminal_customer_id=?').run(id);

            // 插入新关联
            const insertLink = db.prepare(`
                INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
                VALUES (?, ?, ?, ?)
            `);

            for (const customerId of linkedIds) {
                insertLink.run(id, customerId, customerId === effectivePrimaryId ? 1 : 0, today);
            }
        }
    });

    try {
        updateTx();
        res.json({ success: true });
    } catch (e: any) {
        console.error('更新合作伙伴失败', e);
        res.status(500).json({ error: '更新合作伙伴失败' });
    }
});
app.delete('/api/companies/:id', (req, res) => {
    const companyId = Number(req.params.id);
    if (!Number.isInteger(companyId) || companyId <= 0) {
        return res.status(400).json({ error: '合作伙伴ID非法' });
    }

    const company = db.prepare('SELECT id, type_code FROM companies WHERE id = ?').get(companyId) as any;
    if (!company) {
        return res.status(404).json({ error: '合作伙伴不存在' });
    }

    const refs = db.prepare(`
        SELECT
            (SELECT COUNT(*) FROM purchase_contracts WHERE supplier_id = ?) AS purchase_contract_count,
            (SELECT COUNT(*) FROM sales_contracts WHERE customer_id = ?) AS sales_contract_count,
            (SELECT COUNT(*) FROM sales_contracts WHERE terminal_customer_id = ?) AS sales_terminal_contract_count,
            (SELECT COUNT(*) FROM repair_tickets WHERE customer_id = ?) AS repair_customer_count,
            (SELECT COUNT(*) FROM repair_tickets WHERE terminal_customer_id = ?) AS repair_terminal_count,
            (SELECT COUNT(*) FROM return_orders WHERE customer_id = ?) AS return_customer_count,
            (SELECT COUNT(*) FROM return_orders WHERE terminal_customer_id = ?) AS return_terminal_count,
            (SELECT COUNT(*) FROM loan_orders WHERE borrower_id = ?) AS loan_borrower_count,
            (SELECT COUNT(*) FROM loan_orders WHERE terminal_customer_id = ?) AS loan_terminal_count,
            (SELECT COUNT(*) FROM improvement_suggestions WHERE customer_id = ?) AS improvement_customer_count,
            (SELECT COUNT(*) FROM improvement_suggestions WHERE terminal_customer_id = ?) AS improvement_terminal_count,
            (SELECT COUNT(*) FROM loan_contracts WHERE customer_id = ?) AS loan_contract_count
    `).get(
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId,
        companyId
    ) as Record<string, number>;

    const refLabels: Record<string, string> = {
        purchase_contract_count: '采购合同',
        sales_contract_count: '销售合同',
        sales_terminal_contract_count: '销售合同终端客户',
        repair_customer_count: '维修工单客户',
        repair_terminal_count: '维修工单终端客户',
        return_customer_count: '退货单客户',
        return_terminal_count: '退货单终端客户',
        loan_borrower_count: '借出单借用方',
        loan_terminal_count: '借出单终端客户',
        improvement_customer_count: '优化建议客户',
        improvement_terminal_count: '优化建议终端客户',
        loan_contract_count: '出借合同客户',
    };

    const hitRefs = Object.entries(refs || {})
        .filter(([, count]) => Number(count) > 0)
        .map(([key, count]) => `${refLabels[key]} ${count} 条`);
    // 医院：再查上面没覆盖的引用（出借合同、现场运维、现场备件仓、用户数据范围等）
    if (company.type_code === 'TERMINAL_CUSTOMER') {
        const counted = new Set(['sales_contracts', 'repair_tickets', 'return_orders', 'loan_orders', 'improvement_suggestions']);
        for (const r of terminalCustomerRefs(db, companyId)) {
            if (!counted.has(r.table)) hitRefs.push(`${r.label} ${r.count} 条`);
        }
    }

    if (hitRefs.length > 0) {
        return res.status(409).json({
            error: `无法删除：该合作伙伴已被业务单据引用（${hitRefs.join('，')}）`,
        });
    }

    db.prepare('DELETE FROM companies WHERE id = ?').run(companyId);
    res.json({ success: true });
});

// 1.1 TERMINAL CUSTOMERS (under customer)
// 医院（终端客户）只有一个来源：companies（type_code='TERMINAL_CUSTOMER'）+ terminal_customer_links。
// 客户详情页的“终端客户维护”在这里新建医院并关联本客户、修改医院资料、解除关联或删除。
const customerForTerminalError = (companyId: number): { status: number; error: string } | null => {
    const company = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(companyId) as any;
    if (!company) return { status: 404, error: '客户不存在' };
    if (String(company.type_code || '').toUpperCase() !== 'CUSTOMER') {
        return { status: 400, error: '仅允许在“客户”下维护终端客户' };
    }
    return null;
};

/** 解除医院与客户的关联；删掉的是主关联时，把剩下的第一条设为主关联 */
const removeTerminalCustomerLink = (terminalCustomerId: number, customerId: number) => {
    const link = db.prepare(
        'SELECT id, is_primary FROM terminal_customer_links WHERE terminal_customer_id=? AND customer_id=?'
    ).get(terminalCustomerId, customerId) as any;
    if (!link) return;
    db.prepare('DELETE FROM terminal_customer_links WHERE id=?').run(link.id);
    if (Number(link.is_primary) === 1) {
        const another = db.prepare(
            'SELECT id FROM terminal_customer_links WHERE terminal_customer_id=? ORDER BY id LIMIT 1'
        ).get(terminalCustomerId) as any;
        if (another) db.prepare('UPDATE terminal_customer_links SET is_primary=1 WHERE id=?').run(another.id);
    }
};

app.get('/api/companies/:id/terminal-customers', (req, res) => {
    const companyId = Number(req.params.id);
    if (!companyId) return res.status(400).json({ error: '客户ID非法' });
    const bad = customerForTerminalError(companyId);
    if (bad) return res.status(bad.status).json({ error: bad.error });

    const linked = db.prepare(`
        SELECT 
            c.id,
            c.name,
            c.contact_name,
            c.contact_phone,
            c.address,
            c.notes,
            c.created_at,
            l.is_primary,
            ? as company_id
        FROM companies c
        JOIN terminal_customer_links l ON c.id = l.terminal_customer_id
        WHERE l.customer_id = ? AND c.type_code = 'TERMINAL_CUSTOMER'
        ORDER BY l.is_primary DESC, c.id DESC
    `).all(companyId, companyId) as any[];
    res.json(linked);
});

app.post('/api/companies/:id/terminal-customers', (req, res) => {
    const companyId = Number(req.params.id);
    if (!companyId) return res.status(400).json({ error: '客户ID非法' });
    const bad = customerForTerminalError(companyId);
    if (bad) return res.status(bad.status).json({ error: bad.error });

    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: '终端客户名称必填' });

    const typeLabel = (db.prepare(`SELECT label FROM enum_items WHERE type_code='COMPANY_TYPE' AND id='TERMINAL_CUSTOMER'`).get() as any)?.label || '终端客户';
    const today = new Date().toISOString().split('T')[0];
    const createTx = db.transaction(() => {
        const newId = Number(db.prepare(`
            INSERT INTO companies (name, company_type_name, type_code, contact_name, contact_phone, address, notes, custom_fields, created_at)
            VALUES (?, ?, 'TERMINAL_CUSTOMER', ?, ?, ?, ?, '{}', ?)
        `).run(
            name,
            typeLabel,
            req.body?.contact_name || null,
            req.body?.contact_phone || null,
            req.body?.address || null,
            req.body?.notes || null,
            today
        ).lastInsertRowid);
        // 新建的医院只关联本客户，即为主关联
        db.prepare(`
            INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
            VALUES (?, ?, 1, ?)
        `).run(newId, companyId, today);
        return newId;
    });
    res.json({ id: createTx() });
});

app.put('/api/companies/:id/terminal-customers/:terminalId', (req, res) => {
    const companyId = Number(req.params.id);
    const terminalId = Number(req.params.terminalId);
    if (!companyId || !terminalId) return res.status(400).json({ error: '参数非法' });
    const bad = customerForTerminalError(companyId);
    if (bad) return res.status(bad.status).json({ error: bad.error });

    // 只能改关联在本客户下的医院（医院资料各客户共用，改了处处生效）
    if (!getTerminalCustomerOfCompany(companyId, terminalId)) return res.status(404).json({ error: '终端客户不存在' });

    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: '终端客户名称必填' });

    db.prepare(`
        UPDATE companies SET
            name=?,
            contact_name=?,
            contact_phone=?,
            address=?,
            notes=?
        WHERE id=? AND type_code='TERMINAL_CUSTOMER'
    `).run(
        name,
        req.body?.contact_name || null,
        req.body?.contact_phone || null,
        req.body?.address || null,
        req.body?.notes || null,
        terminalId
    );
    res.json({ success: true });
});

app.delete('/api/companies/:id/terminal-customers/:terminalId', (req, res) => {
    const companyId = Number(req.params.id);
    const terminalId = Number(req.params.terminalId);
    if (!companyId || !terminalId) return res.status(400).json({ error: '参数非法' });

    if (!getTerminalCustomerOfCompany(companyId, terminalId)) return res.status(404).json({ error: '终端客户不存在' });

    const otherLinks = Number((db.prepare(
        'SELECT COUNT(*) AS n FROM terminal_customer_links WHERE terminal_customer_id=? AND customer_id<>?'
    ).get(terminalId, companyId) as any).n);
    if (otherLinks > 0) {
        // 医院还关联着其他客户：只解除与本客户的关联
        db.transaction(() => removeTerminalCustomerLink(terminalId, companyId))();
        return res.json({ success: true, deleted: false });
    }

    // 只关联本客户：没有业务引用时连医院一起删除；有引用时不能删（医院至少保留一个关联客户）
    const refs = terminalCustomerRefs(db, terminalId);
    if (refs.length > 0) {
        return res.status(409).json({
            error: `无法删除：该终端客户已被业务单据引用（${refs.map((r) => `${r.label} ${r.count} 条`).join('，')}）`,
        });
    }
    db.transaction(() => {
        db.prepare('DELETE FROM terminal_customer_links WHERE terminal_customer_id=?').run(terminalId);
        db.prepare(`DELETE FROM companies WHERE id=? AND type_code='TERMINAL_CUSTOMER'`).run(terminalId);
    })();
    res.json({ success: true, deleted: true });
});

// 客户关联终端客户 API - Requirements: 5.3
// POST /api/customers/:id/link-terminal-customer
app.post('/api/customers/:id/link-terminal-customer', (req, res) => {
    const customerId = Number(req.params.id);
    const terminalCustomerId = Number(req.body?.terminal_customer_id);
    
    if (!customerId || !terminalCustomerId) {
        return res.status(400).json({ error: '参数非法' });
    }
    
    // 验证客户存在且类型为 CUSTOMER
    const customer = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(customerId) as any;
    if (!customer) {
        return res.status(404).json({ error: '客户不存在' });
    }
    if (String(customer.type_code || '').toUpperCase() !== 'CUSTOMER') {
        return res.status(400).json({ error: '仅允许为"客户"类型关联终端客户' });
    }
    
    // 验证终端客户存在且类型为 TERMINAL_CUSTOMER
    const terminalCustomer = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(terminalCustomerId) as any;
    if (!terminalCustomer) {
        return res.status(404).json({ error: '终端客户不存在' });
    }
    if (String(terminalCustomer.type_code || '').toUpperCase() !== 'TERMINAL_CUSTOMER') {
        return res.status(400).json({ error: '目标公司不是终端客户类型' });
    }
    
    // 检查是否已存在关联
    const existingLink = db.prepare(
        'SELECT id FROM terminal_customer_links WHERE terminal_customer_id=? AND customer_id=?'
    ).get(terminalCustomerId, customerId) as any;
    
    if (existingLink) {
        return res.status(409).json({ error: '该终端客户已与此客户关联' });
    }
    
    // 检查该终端客户是否已有主关联
    const hasPrimary = db.prepare(
        'SELECT id FROM terminal_customer_links WHERE terminal_customer_id=? AND is_primary=1'
    ).get(terminalCustomerId) as any;
    
    const today = new Date().toISOString().split('T')[0];
    
    // 如果没有主关联，则设为主关联；否则设为非主关联
    const isPrimary = hasPrimary ? 0 : 1;
    
    db.prepare(`
        INSERT INTO terminal_customer_links (terminal_customer_id, customer_id, is_primary, created_at)
        VALUES (?, ?, ?, ?)
    `).run(terminalCustomerId, customerId, isPrimary, today);
    
    res.json({ success: true, is_primary: isPrimary === 1 });
});

// 客户解除终端客户关联 API - Requirements: 5.4
// DELETE /api/customers/:id/unlink-terminal-customer/:terminalId
app.delete('/api/customers/:id/unlink-terminal-customer/:terminalId', (req, res) => {
    const customerId = Number(req.params.id);
    const terminalCustomerId = Number(req.params.terminalId);
    
    if (!customerId || !terminalCustomerId) {
        return res.status(400).json({ error: '参数非法' });
    }
    
    // 验证客户存在且类型为 CUSTOMER
    const customer = db.prepare('SELECT id, type_code FROM companies WHERE id=?').get(customerId) as any;
    if (!customer) {
        return res.status(404).json({ error: '客户不存在' });
    }
    if (String(customer.type_code || '').toUpperCase() !== 'CUSTOMER') {
        return res.status(400).json({ error: '仅允许为"客户"类型解除终端客户关联' });
    }
    
    // 验证关联是否存在
    const existingLink = db.prepare(
        'SELECT id, is_primary FROM terminal_customer_links WHERE terminal_customer_id=? AND customer_id=?'
    ).get(terminalCustomerId, customerId) as any;
    
    if (!existingLink) {
        return res.status(404).json({ error: '该终端客户与此客户无关联' });
    }
    
    // 检查该终端客户是否还有其他关联客户 - Requirements: 5.4
    const linkCount = db.prepare(
        'SELECT COUNT(*) as count FROM terminal_customer_links WHERE terminal_customer_id=?'
    ).get(terminalCustomerId) as any;
    
    if ((linkCount?.count || 0) <= 1) {
        return res.status(400).json({ error: '终端客户必须保留至少一个关联客户，无法解除最后一个关联' });
    }
    
    // 删除关联；删掉的是主关联时补选新的主关联
    db.transaction(() => removeTerminalCustomerLink(terminalCustomerId, customerId))();

    res.json({ success: true });
});

// 终端客户业务统计 - Requirements: 7.1, 7.2, 7.3, 7.4
// GET /api/terminal-customers/:id/stats
app.get('/api/terminal-customers/:id/stats', (req, res) => {
    const terminalCustomerId = Number(req.params.id);
    if (!terminalCustomerId) {
        return res.status(400).json({ error: '终端客户ID非法' });
    }

    const tc = db
        .prepare(`SELECT name FROM companies WHERE id=? AND type_code='TERMINAL_CUSTOMER'`)
        .get(terminalCustomerId) as any;
    if (!tc) {
        return res.status(404).json({ error: '终端客户不存在' });
    }
    const terminalCustomerName = String(tc.name || '');

    const sales = db.prepare(`
        SELECT
            COUNT(*) as count,
            COALESCE(SUM(total_amount), 0) as amount
        FROM sales_contracts
        WHERE terminal_customer_id = ?
    `).get(terminalCustomerId) as any;

    const repairs = db.prepare('SELECT COUNT(*) as count FROM repair_tickets WHERE terminal_customer_id = ?')
        .get(terminalCustomerId) as any;
    const returns = db.prepare('SELECT COUNT(*) as count FROM return_orders WHERE terminal_customer_id = ?')
        .get(terminalCustomerId) as any;
    const loans = db.prepare('SELECT COUNT(*) as count FROM loan_orders WHERE terminal_customer_id = ?')
        .get(terminalCustomerId) as any;
    const improvements = db.prepare('SELECT COUNT(*) as count FROM improvement_suggestions WHERE terminal_customer_id = ?')
        .get(terminalCustomerId) as any;

    // 库存：按终端客户维度汇总 stock_movements 的净持有量（跨客户聚合）
    const inventory = db.prepare(`
        SELECT
            COUNT(*) as product_models,
            COALESCE(SUM(net_qty), 0) as total_quantity
        FROM (
            SELECT
                product_model_id,
                SUM(-quantity) as net_qty
            FROM stock_movements
            WHERE terminal_customer_id = ?
            GROUP BY product_model_id
            HAVING SUM(-quantity) != 0
        ) t
    `).get(terminalCustomerId) as any;

    res.json({
        terminal_customer_id: terminalCustomerId,
        terminal_customer_name: terminalCustomerName,
        sales_contracts: { count: Number(sales?.count || 0), amount: Number(sales?.amount || 0) },
        repair_tickets: { count: Number(repairs?.count || 0) },
        return_orders: { count: Number(returns?.count || 0) },
        loan_orders: { count: Number(loans?.count || 0) },
        improvement_suggestions: { count: Number(improvements?.count || 0) },
        inventory: { product_models: Number(inventory?.product_models || 0), total_quantity: Number(inventory?.total_quantity || 0) }
    });
});

// 获取所有终端客户列表（用于关联选择器）- Requirements: 5.3
app.get('/api/terminal-customers', (req, res) => {
    const rows = db.prepare(`
        SELECT 
            c.id, c.name, c.contact_name, c.contact_phone, c.address, c.notes, c.created_at
        FROM companies c
        WHERE c.type_code = 'TERMINAL_CUSTOMER'
        ORDER BY c.name ASC
    `).all();
    res.json(rows);
});

// 2. PRODUCTS
app.get('/api/products', (req, res) => {
    const rows = db.prepare('SELECT * FROM products ORDER BY id DESC').all();
    res.json(rows.map((r: any) => ({...r, bom: JSON.parse(r.bom || '[]')})));
});
app.post('/api/products', (req, res) => {
    try {
        const data = req.body || {};
        const ruleViolations = validateProductPayload(data);
        const bomRows = parseProductBomPayload(data.bom);
        const bomRefViolations = validateBomMaterialReferences(bomRows);
        const violations = [...ruleViolations, ...bomRefViolations];
        if (violations.length > 0) {
            return res.status(400).json({
                error: getFirstRuleViolationMessage(violations),
                details: violations,
            });
        }

        const modelCode = String(data.model_code).trim();
        const existing = db.prepare('SELECT id FROM products WHERE model_code = ?').get(modelCode) as any;
        if (existing) {
            return res.status(409).json({ error: '型号编码已存在，请更换' });
        }

        const materialAttribute = data.material_attribute ?? 'FINISHED';
        const trackMode = data.track_mode === 'QUANTITY' && materialAttribute !== 'FINISHED' ? 'QUANTITY' : 'SERIAL';
        if (data.track_mode === 'QUANTITY' && trackMode !== 'QUANTITY') {
            return res.status(400).json({ error: '成品只能按序列号管理' });
        }

        const created = db.transaction(() => {
            registerCode(db, modelCode, 'PRODUCT');
            const payload = {
                model_name: String(data.model_name).trim(),
                model_code: modelCode,
                version: data.version ?? null,
                manufacturer: data.manufacturer ?? null,
                specs: data.specs ?? null,
                description: data.description ?? null,
                material_attribute: materialAttribute,
                standard_price: Number(data.standard_price ?? 0),
                bom: JSON.stringify(bomRows),
                // 管理方式（S5）：默认序列号；成品只能按序列号
                track_mode: trackMode,
                unit: data.unit ? String(data.unit).trim() : null,
            };
            const info = db.prepare(`
                INSERT INTO products (
                    model_name,
                    model_code,
                    version,
                    manufacturer,
                    specs,
                    description,
                    material_attribute,
                    standard_price,
                    bom,
                    track_mode,
                    unit
                ) VALUES (
                    @model_name,
                    @model_code,
                    @version,
                    @manufacturer,
                    @specs,
                    @description,
                    @material_attribute,
                    @standard_price,
                    @bom,
                    @track_mode,
                    @unit
                )
            `).run(payload);
            return { id: info.lastInsertRowid, model_code: modelCode };
        })();
        res.json(created);
    } catch (e: any) {
        console.error('创建产品失败', e);
        res.status(500).json({ error: '创建产品失败', details: String(e?.message || e) });
    }
});
app.put('/api/products/:id', (req, res) => {
    try {
        const productId = Number(req.params.id);
        if (!Number.isInteger(productId) || productId <= 0) {
            return res.status(400).json({ error: '产品ID非法' });
        }

        const existingProduct = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as any;
        if (!existingProduct) {
            return res.status(404).json({ error: '产品型号不存在' });
        }

        const data = req.body || {};
        const bomRows =
            data.bom === undefined
                ? JSON.parse(existingProduct.bom || '[]')
                : parseProductBomPayload(data.bom);
        const mergedData = {
            ...existingProduct,
            ...data,
            model_code: data.model_code ?? existingProduct.model_code,
            bom: bomRows,
        };
        const ruleViolations = validateProductPayload(mergedData, { currentProductId: productId });
        const bomRefViolations = validateBomMaterialReferences(bomRows);
        const violations = [...ruleViolations, ...bomRefViolations];
        if (violations.length > 0) {
            return res.status(400).json({
                error: getFirstRuleViolationMessage(violations),
                details: violations,
            });
        }

        // 管理方式（S5）：按数量管理的物料不能改成成品；改管理方式走库存设置的规则
        if ((mergedData.material_attribute ?? 'FINISHED') === 'FINISHED' && (existingProduct.track_mode || 'SERIAL') === 'QUANTITY' && data.track_mode !== 'SERIAL') {
            return res.status(400).json({ error: '按数量管理的物料不能设为成品，请先改为序列号管理' });
        }
        if (data.track_mode !== undefined && data.track_mode !== (existingProduct.track_mode || 'SERIAL')) {
            try {
                warehouse.wh.updateStockSettings(productId, { track_mode: data.track_mode });
            } catch (e: any) {
                return sendStockError(res, e, '更新产品失败');
            }
        }

        const modelCode = String(mergedData.model_code).trim();
        const duplicate = db
            .prepare('SELECT id FROM products WHERE model_code = ? AND id <> ?')
            .get(modelCode, productId) as any;
        if (duplicate) {
            return res.status(409).json({ error: '型号编码已存在，请更换' });
        }

        const payload = {
            id: productId,
            model_name: String(mergedData.model_name).trim(),
            model_code: modelCode,
            version: mergedData.version ?? null,
            manufacturer: mergedData.manufacturer ?? null,
            specs: mergedData.specs ?? null,
            description: mergedData.description ?? null,
            material_attribute: mergedData.material_attribute ?? 'FINISHED',
            standard_price: Number(mergedData.standard_price ?? 0),
            bom: JSON.stringify(bomRows),
        };
        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE products SET
                    model_name=@model_name,
                    model_code=@model_code,
                    version=@version,
                    manufacturer=@manufacturer,
                    specs=@specs,
                    description=@description,
                    material_attribute=@material_attribute,
                    standard_price=@standard_price,
                    bom=@bom
                WHERE id=@id
            `).run(payload);

            db.prepare(`
                UPDATE devices
                SET model_name = @model_name,
                    model_code = @model_code
                WHERE product_model_id = @id
            `).run(payload);
        });

        tx();
        res.json({ success: true });
    } catch (e: any) {
        console.error('更新产品失败', e);
        res.status(500).json({ error: '更新产品失败', details: String(e?.message || e) });
    }
});
app.delete('/api/products/:id', (req, res) => {
    const id = req.params.id;
    const hasDevices = db.prepare('SELECT count(*) as c FROM devices WHERE product_model_id=?').get(id) as any;
    if (hasDevices.c > 0) return res.status(409).json({ error: `无法删除：该型号下仍有 ${hasDevices.c} 台设备库存记录。` });
    const hasBalance = db.prepare('SELECT COALESCE(SUM(quantity), 0) as q FROM stock_balances WHERE product_id=?').get(id) as any;
    if (Number(hasBalance.q) > 0) return res.status(409).json({ error: `无法删除：该物料还有 ${hasBalance.q} 的库存。` });
    const hasPurchaseLines = db.prepare('SELECT count(*) as c FROM purchase_contract_lines WHERE product_model_id=?').get(id) as any;
    const hasSalesLines = db.prepare('SELECT count(*) as c FROM sales_contract_lines WHERE product_model_id=?').get(id) as any;
    if (hasPurchaseLines.c > 0 || hasSalesLines.c > 0) {
        return res.status(409).json({
            error: `无法删除：该型号已被合同明细引用（采购 ${hasPurchaseLines.c} 条，销售 ${hasSalesLines.c} 条）。`
        });
    }
    db.prepare('DELETE FROM products WHERE id=?').run(id);
    res.json({ success: true });
});

// 3. CONTRACTS
// ============================================
// 合同流程（S2）：引擎读写合同的适配层，实现见 backend/flow
// ============================================
const contractOps: ContractOps = {
    info: (type, id) => {
        const c = db.prepare(`SELECT * FROM ${getContractTableName(type)} WHERE id = ?`).get(id) as any;
        if (!c) return null;
        return {
            id,
            type,
            contract_no: c.contract_no,
            title: type === 'PURCHASE' ? (c.supplier_name || '') : (c.project_name || c.sign_company_name || ''),
            audit_status: getContractAuditStatus(c),
            owner_id: c.owner_id ?? null,
            created_by_id: c.created_by_id ?? null,
            dates: {
                delivery_deadline: c.delivery_deadline ?? null,
                warranty_end_date: c.warranty_end_date ?? null,
                term_plan_date: financeService.flowFacts(type, id).term_plan_date,
            },
        };
    },
    validateForSubmit: (type, id) => {
        const contract = db.prepare(`SELECT * FROM ${getContractTableName(type)} WHERE id = ?`).get(id) as any;
        const lineSummary = getContractLineSummary(type, id);
        if (lineSummary.line_count <= 0) return [{ field: 'lines', message: '提交审批前必须至少存在一条合同明细' }];
        return [
            ...validateContractAmountExactMatch(lineSummary.goods_amount, contract.total_amount, contract.adjustment_amount || 0),
            // 有款项计划时：款项合计 = 合同总额（S3 需求 2.5）
            ...validateTermsTotal(financeService.terms(type, id), Number(contract.total_amount || 0)),
            ...(type === 'PURCHASE'
                ? validatePurchaseContractAmounts(id, contract.total_amount, contract.adjustment_amount || 0)
                : validateSalesContractAmounts(id, contract.total_amount, contract.adjustment_amount || 0)),
        ];
    },
    keyContent: (type, id) => {
        const c = db.prepare(`SELECT * FROM ${getContractTableName(type)} WHERE id = ?`).get(id) as any;
        const lines = db.prepare(`SELECT id, product_model_id, quantity, unit_price FROM ${getContractLineTableName(type)} WHERE contract_id = ?`).all(id) as any[];
        return buildKeyContent({
            partner_id: type === 'PURCHASE' ? c.supplier_id : c.customer_id,
            adjustment_amount: c.adjustment_amount,
            total_amount: c.total_amount,
            lines,
            terms: financeService.terms(type, id).map((t) => ({ name: t.name_code, amount: t.amount, trigger_event: t.trigger_event, offset_days: t.offset_days })),
        });
    },
    facts: (type, id) => {
        const c = db.prepare(`SELECT * FROM ${getContractTableName(type)} WHERE id = ?`).get(id) as any;
        const lines = getContractLineSummary(type, id);
        const finance: any = type === 'PURCHASE' ? getPurchaseFinancialSummary(id) : getSalesFinancialSummary(id);
        const termFacts = financeService.flowFacts(type, id);
        return {
            planned_quantity: lines.planned_quantity,
            // 到货需验收（S5）：仍在待检、不合格未处理的不算“已入库”
            executed_quantity: type === 'PURCHASE' ? Math.max(0, lines.executed_quantity - warehouse.wh.uninspectedQuantity(id)) : lines.executed_quantity,
            reserved_quantity: type === 'SALES' ? warehouse.wh.reservedQuantity(id) : 0,
            total_amount: Number(c?.total_amount || 0),
            paid_amount: Number(finance.paid_amount || 0),
            received_amount: Number(finance.received_amount || 0),
            invoiced_amount: Number(finance.invoiced_amount || 0),
            dates: { delivery_deadline: c?.delivery_deadline ?? null, warranty_end_date: c?.warranty_end_date ?? null },
            today: localDate(Date.now()),
            signed_copy: termFacts.signed_copy,
            term_settled: termFacts.term_settled,
            acceptance_done: type === 'SALES' ? site.acceptance.acceptanceDone(id) : false,
        };
    },
    evidenceDocNo: (type, id, condition) => {
        if (condition === 'INBOUND_ALL' || condition === 'OUTBOUND_ALL') {
            return (db.prepare(`SELECT doc_no FROM stock_documents WHERE contract_type = ? AND contract_id = ? ORDER BY id DESC LIMIT 1`).get(type, id) as any)?.doc_no ?? null;
        }
        if (condition === 'INVOICE_ALL') {
            return (db.prepare(`SELECT invoice_no FROM invoice_records WHERE contract_type = ? AND contract_id = ? ORDER BY id DESC LIMIT 1`).get(type, id) as any)?.invoice_no ?? null;
        }
        if (condition === 'PAID_RATIO') {
            const row = db.prepare(`SELECT id FROM payment_records WHERE contract_id = ? ORDER BY id DESC LIMIT 1`).get(id) as any;
            return row ? `付款记录 #${row.id}` : null;
        }
        if (condition === 'RECEIVED_RATIO') {
            const row = db.prepare(`SELECT id FROM receipt_records WHERE contract_id = ? ORDER BY id DESC LIMIT 1`).get(id) as any;
            return row ? `收款记录 #${row.id}` : null;
        }
        if (condition === 'SIGNED_COPY') {
            const row = db.prepare(`SELECT file_name FROM attachments WHERE kind = 'SIGNED_COPY' AND deleted_at IS NULL AND entity_type = ? AND entity_id = ? ORDER BY id LIMIT 1`)
                .get(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', id) as any;
            return row ? `附件 ${row.file_name}` : null;
        }
        return null;
    },
    hasExecutionOrFinance: (type, id) => {
        const lines = getContractLineSummary(type, id);
        const finance: any = type === 'PURCHASE' ? getPurchaseFinancialSummary(id) : getSalesFinancialSummary(id);
        return lines.executed_quantity > 0 || Number(finance.paid_amount || 0) > 0 || Number(finance.received_amount || 0) > 0 || Number(finance.invoiced_amount || 0) > 0;
    },
    setAuditStatus: (type, id, next, opts = {}) => {
        const table = getContractTableName(type);
        const contract = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as any;
        const current = getContractAuditStatus(contract);
        if (current === next) return;
        const violations = opts.revoke ? validateContractRevokeApproval(current) : validateContractAuditTransition(current, next);
        if (violations.length > 0) throw new FlowError(409, getFirstRuleViolationMessage(violations), violations);
        const approved = next === 'APPROVED';
        db.prepare(`UPDATE ${table} SET audit_status = ?, approved_at = ?, approved_by = ?, approved_by_id = ? WHERE id = ?`).run(
            next,
            approved ? (opts.approvedAt ?? new Date().toISOString()) : null,
            approved ? (opts.approvedBy ?? null) : null,
            approved ? (opts.approvedById ?? null) : null,
            id
        );
        const entity = type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
        logContractFieldChange(entity, id, 'audit_status', current, next);
        createOperationLog(entity, id, 'STATUS_CHANGE', opts.reason ? `审核状态变更为 ${next}，${opts.reason}` : `审核状态变更为 ${next}`);
    },
    recordVersion: (type, id, action, opts = {}) => {
        recordContractVersion(type, id, action, { reason: opts.reason, changeRequestId: opts.changeRequestId });
        // 终止、撤销审核：释放该销售合同的全部预留（S5）
        if (type === 'SALES' && (action === 'TERMINATED' || action === 'REVOKED')) {
            warehouse.wh.releaseExcessReservations(id, action === 'TERMINATED' ? '合同终止' : '合同撤销审核', { all: true });
        }
    },
    currentVersionNo: (type, id) =>
        Number((db.prepare('SELECT MAX(version_no) AS v FROM contract_versions WHERE contract_type = ? AND contract_id = ?').get(type, id) as any)?.v || 0),
    dryRunChange: (type, id, body) => {
        const rollback = new Error('dry-run');
        let diff: unknown = null;
        const before = getContractSnapshot(type, id);
        try {
            db.transaction(() => {
                applyContractChange(type, id, body, { reason: '预校验' });
                diff = computeContractSnapshotDiff(before, getContractSnapshot(type, id));
                throw rollback;
            })();
        } catch (error) {
            if (error !== rollback) toFlowError(error);
        }
        return { diff };
    },
    applyChange: (type, id, body, opts) => {
        applyContractChange(type, id, body, opts);
        // 变更减少了数量：释放多余预留（S5）
        if (type === 'SALES') warehouse.wh.releaseExcessReservations(id, `合同变更：${opts.reason}`);
    },
};

const flowEngine = setupFlow(app, db, contractOps);
const flowViews = new FlowViews(flowEngine);

registerFinanceRoutes(app, db, financeService, {
    syncAggregates: (type, id) => { getContractSyncAggregates(type, id); },
    logFinance: (type, id, action, amount, info) =>
        logFinancialOperation(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', id, action as OperationAction, amount, info),
    recheck: (type, id) => flowEngine.recheckAuto(type, id),
    currentSteps: (type, id) => flowViews.currentSteps(type, id),
});

registerStockReversalRoutes(app, db, {
    generateDocNo,
    createMovement: (modelId, modelName, warehouse, typeId, typeName, qty, docNo, contractId, contractType, companyId, companyName, terminalId, terminalName) =>
        createMovement(modelId, modelName, warehouse, typeId, typeName, qty, docNo, contractId, contractType, companyId, companyName, terminalId, terminalName),
    logOperation: (type, contractId, description) =>
        createOperationLog(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', contractId, 'UPDATE', description),
    recheck: (type, id) => flowEngine.recheckAuto(type, id),
    // 仓储模块在下方创建，接口被调用时才取用
    get ledger() { return warehouse.ledger; },
    afterGenericReversal: (doc, reversed) => {
        if (doc.ref_type === 'MATERIAL_ISSUE' && doc.business_type === 'ISSUE_OUT') warehouse.wh.afterIssueReversed(doc.ref_id, reversed);
        // S6：出库冲红的设备清空“待安装”
        if (doc.business_type === 'SALES_OUT') site.profiles.onShipReversed(reversed.serials);
        // 退货收货冲红：退货单回到待收货，恢复原销售合同与客户
        if (doc.ref_type === 'RETURN' && doc.business_type === 'RETURN_IN') returnStock.afterReceiveReversed(doc.ref_id, reversed.serials);
    },
});

// 维修工单（S4：编号生成、来源、接单 / 记录 / 完成 / 重新打开）
const repairService = new RepairService(db, {
    createMovement: (modelId, modelName, warehouse, typeId, typeName, qty, docNo, contractId, contractType, companyId, companyName, terminalId, terminalName) =>
        createMovement(modelId, modelName, warehouse, typeId, typeName, qty, docNo, contractId, contractType, companyId, companyName, terminalId, terminalName),
    log: (entityId, action, description, fieldName, oldValue, newValue) =>
        createOperationLog('REPAIR_TICKET', entityId, action as OperationAction, description, fieldName, oldValue, newValue),
    customerCompany: (id) => getCustomerCompany(id),
    terminalOfCompany: (companyId, terminalId) => getTerminalCustomerOfCompany(companyId, terminalId),
    siteManagerIds: () => notifyService.siteManagerIds(),
});

// 仓储作业（S5）：写库存统一经 warehouse.ledger；报废、让步接收、盘点差异的确认环节
const warehouse = setupWarehouse(app, db, {
    docNo: generateDocNo,
    recheck: (type, id) => flowEngine.recheckAuto(type, id),
    flushRechecks: () => flowEngine.flushRechecks(),
    logContract: (type, id, description) => createOperationLog(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', id, 'UPDATE', description),
    logDevice: (deviceId, description) => createOperationLog('DEVICE', deviceId, 'UPDATE', description),
    confirm: {
        calendar: () => flowEngine.calendar(),
        userContext: (at) => flowEngine.userContext(at),
        warehouseManagers: (warehouseId) => warehouse.ledger.managerIds(warehouseId),
    },
});
// 现场运维（S6）：档案、验收、巡查养护、院方确认、维修时限、培训、SPD 核查、看板与月报
const site = setupSite(app, db, {
    calendar: () => flowEngine.calendar(),
    siteManagerIds: () => notifyService.siteManagerIds(),
    sms: (phone, title, content, link) => notifyService.smsToPhone(phone, title, content, link.includes('#') ? link.slice(link.indexOf('#')) : link),
    publicBaseUrl: () => notifyPublicBaseUrl(),
    recheck: (type, id) => flowEngine.recheckAuto(type, id),
    flushRechecks: () => flowEngine.flushRechecks(),
    repairs: repairService,
    warehouse,
    logDevice: (deviceId, description) => createOperationLog('DEVICE', deviceId, 'UPDATE', description),
    logRepair: (ticketId, _action, description) => createOperationLog('REPAIR_TICKET', ticketId, 'UPDATE', description),
});
financeService.acceptanceDateOf = (id) => site.acceptance.acceptanceDate(id);
// 期初数据导入（WP3）：物料、合作伙伴与医院、在库设备、数量库存、未执行完的合同、医院在用设备
setupImport(app, db, {
    ledger: warehouse.ledger,
    profiles: site.profiles,
    maintenance: site.maintenance,
    acceptance: site.acceptance,
    flow: flowEngine,
    createContract: (type, body) => (type === 'PURCHASE' ? createPurchaseContract(body) : createSalesContract(body)),
    syncAggregates: (type, id) => { getContractSyncAggregates(type, id); },
    log: (entity, id, description, action) => { createOperationLog(entity, id, action ?? 'CREATE', description); },
});

const warehouseJobDeps: WarehouseJobDeps = {
    wh: warehouse.wh,
    st: warehouse.st,
    confirm: warehouse.confirm,
    calendar: () => flowEngine.calendar(),
    assetHandler: (terminalId, customerId) => repairService.engineersFor(customerId, terminalId)[0] ?? notifyService.siteManagerIds()[0] ?? null,
};

// 下一笔未结款项（合同跟踪、手机“我的合同”）
flowViews.nextTermOf = (type, id) => {
    const next = financeService.termsView(type, id).terms.find((t) => t.status !== 'SETTLED');
    return next ? { name: next.name, plan_date: next.plan_date, status: next.status, unsettled_amount: next.unsettled_amount } : null;
};

/** 早报、周报所需数据（S2 日报与看板、S3 款项） */
const digestDeps: DigestDeps = {
    flowDigest: (userId) => flowViews.digest(userId) as any,
    termsDueToday: (userId, today) => {
        const out: Array<{ contract_no: string; term_name: string; amount: number | null }> = [];
        for (const type of ['PURCHASE', 'SALES'] as const) {
            const rows = db.prepare(`
                SELECT id, contract_no FROM ${getContractTableName(type)} WHERE COALESCE(owner_id, created_by_id) = ? AND COALESCE(audit_status, 'DRAFT') = 'APPROVED'
                  AND id IN (SELECT contract_id FROM contract_payment_terms WHERE contract_type = ?)
            `).all(userId, type) as any[];
            for (const c of rows) {
                for (const t of financeService.termsView(type, c.id, today).terms) {
                    if (t.plan_date === today && t.status !== 'SETTLED') out.push({ contract_no: c.contract_no, term_name: t.name, amount: t.unsettled_amount });
                }
            }
        }
        return out;
    },
    board: (userId) => {
        const user = loadAuthUser(db, userId);
        const scope = user ? new RequestScope(db, user) : null;
        return flowViews.board((type, id) => (scope ? scope.visibleContractIds(type).has(id) : false));
    },
};

registerNotifyRoutes(app, db, notifyService);
registerWechatRoutes(app, db, qrSecret);
// 我的待办（WP6）：电脑端「我的待办」与手机首页共用同一汇总（backend/todos.ts）
const warehouseTodos: WarehouseTodoSource = {
    confirmTasks: (userId) => warehouse.confirm.myTasks(userId, 'pending'),
    transfersToReceive: () => warehouse.wh.listTransfers({ mine: true }),
    myStocktakes: () => warehouse.st.list({ mine: true }).filter((s) => s.my_role === 'COUNTER' ? ['DRAFT', 'COUNTING'].includes(s.status) : s.status === 'REVIEWING'),
    pendingInspections: () => Number((db.prepare(`SELECT COUNT(*) AS c FROM inspection_lines WHERE result IS NULL`).get() as any).c),
    oldPartsDue: (userId) => db.prepare(`
        SELECT i.id AS issue_id, i.issue_no, COUNT(*) AS count FROM material_issue_lines l JOIN material_issues i ON i.id = l.issue_id
        WHERE i.created_by = ? AND l.old_part_disposal <> 'NONE' AND l.old_part_received_at IS NULL AND i.status <> 'REVERSED' GROUP BY i.id
    `).all(userId) as any[],
};
const todoCollector = createTodoCollector(db, { views: flowViews, notify: notifyService, warehouse: warehouseTodos });
registerTodoRoutes(app, todoCollector);
registerMobileRoutes(app, db, {
    views: flowViews,
    finance: financeService,
    notify: notifyService,
    repairs: repairService,
    deviceHistory: (sn) => buildDeviceHistory(sn),
    deviceLog: (deviceId, description, oldValue, newValue) => createOperationLog('DEVICE', deviceId, 'UPDATE', description, 'location', oldValue, newValue),
    qrSecret,
    todos: todoCollector,
    warehouse: {
        ...warehouseTodos,
        usableMessage: (sn, contractId) => {
            try {
                warehouse.ledger.assertUsable([sn], contractId);
                return null;
            } catch (e: any) {
                return e?.message ?? '设备暂不可用';
            }
        },
        markSeen: (sn) => warehouse.wh.markSeen(sn),
    },
});

/** 登记收付款、发票后返回的款项与当前环节（S3） */
const financeResult = (type: ContractTypeCode, id: number) => ({
    terms: financeService.termsView(type, id),
    current_steps: flowViews.currentSteps(type, id),
});

app.get('/api/purchase-contracts', (req, res) => {
    const rows = attachUserNames(scopeFilter('PURCHASE_CONTRACT', db.prepare('SELECT * FROM purchase_contracts ORDER BY id DESC').all() as any[]));
    // 执行状态按“合同明细行计划 vs 执行汇总”计算（正确进销存口径）
    const lineSummary = db.prepare(`
        SELECT
            contract_id,
            COALESCE(SUM(quantity), 0) as planned_quantity,
            COALESCE(SUM(delivered_quantity), 0) as executed_quantity,
            COALESCE(SUM(amount), 0) as goods_amount
        FROM purchase_contract_lines
        GROUP BY contract_id
    `).all() as any[];
    const summaryMap: Record<number, { planned_quantity: number; executed_quantity: number; goods_amount: number }> = {};
    lineSummary.forEach(r => {
        summaryMap[r.contract_id] = {
            planned_quantity: Number(r.planned_quantity || 0),
            executed_quantity: Number(r.executed_quantity || 0),
            goods_amount: roundCurrencyAmount(r.goods_amount || 0),
        };
    });

    res.json(rows.map((r: any) => {
        const summary = summaryMap[r.id] || { planned_quantity: 0, executed_quantity: 0, goods_amount: 0 };
        const planned = summary.planned_quantity;
        const executed = summary.executed_quantity;
        const inbound_quantity = executed;
        const inbound_status = planned <= 0
            ? '无明细'
            : executed <= 0
                ? `未入库 0/${planned}`
                : executed >= planned
                    ? `已完成 ${executed}/${planned}`
                    : `部分入库 ${executed}/${planned}`;
        return {
            ...r,
            custom_fields: JSON.parse(r.custom_fields || '{}'),
            goods_amount: summary.goods_amount,
            adjustment_amount: roundCurrencyAmount(r.adjustment_amount || 0),
            audit_status: getContractAuditStatus(r),
            planned_quantity: planned,
            executed_quantity: executed,
            inbound_quantity,
            inbound_status
        };
    }));
});
/**
 * 新建采购合同（草稿）：接口与期初导入（backend/import）共用同一套校验与写入。
 * 不通过时抛 createHttpError（status、message、details）；写入在事务内（调用方已开事务时为保存点）。
 */
const createPurchaseContract = (body: unknown): number => {
    const parsed = purchaseContractCreateSchema.safeParse(body);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        throw createHttpError(400, getFirstValidationMessage(details), details);
    }

    const data = parsed.data as any;
    const amountViolations = validateOptionalAmount(data.adjustment_amount, {
        field: 'adjustment_amount',
        label: '调整金额',
    });
    if (amountViolations.length > 0) {
        throw createHttpError(400, getFirstRuleViolationMessage(amountViolations), amountViolations);
    }
    const dateViolations = validatePurchaseContractDates(data);
    if (dateViolations.length > 0) {
        throw createHttpError(400, dateViolations[0].message, dateViolations);
    }

    // 合同负责人：默认发起人；指定他人时需在职且具有合同发起人或部门负责人角色
    if (data.owner_id) {
        const ownerError = validateContractOwner(db, data.owner_id);
        if (ownerError) throw createHttpError(400, ownerError);
    }
    const ownerId = data.owner_id ?? actorId();

    const supplier = db.prepare('SELECT id, name, type_code FROM companies WHERE id=?').get(data.supplier_id) as any;
    if (!supplier) {
        throw createHttpError(404, '供应商不存在');
    }
    if (String(supplier.type_code || '').toUpperCase() !== 'SUPPLIER') {
        throw createHttpError(400, 'supplier_id 必须指向供应商类型合作伙伴');
    }

    if (!data.supplier_name) {
        data.supplier_name = supplier?.name || '';
    }
    const lineDraftResult = Array.isArray(data.lines) && data.lines.length > 0
        ? prepareContractLineDrafts('PURCHASE', null, data.lines as ContractLineDraftPayload[])
        : null;
    const effectiveAdjustmentAmount = roundCurrencyAmount(data.adjustment_amount || 0);
    const effectiveTotalAmount = lineDraftResult
        ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
        : Number(data.total_amount);

    let contractId = 0;
    const tx = db.transaction(() => {
        const info = db.prepare(`
            INSERT INTO purchase_contracts (
                contract_no,
                supplier_id,
                supplier_name,
                total_amount,
                goods_amount,
                adjustment_amount,
                created_at,
                warranty_years,
                warranty_start_date,
                warranty_end_date,
                delivery_deadline,
                notes,
                custom_fields,
                payment_progress_id,
                audit_status,
                created_by_id,
                owner_id
            ) VALUES (
                @contract_no,
                @supplier_id,
                @supplier_name,
                @total_amount,
                @goods_amount,
                @adjustment_amount,
                @created_at,
                @warranty_years,
                @warranty_start_date,
                @warranty_end_date,
                @delivery_deadline,
                @notes,
                @custom_fields,
                @payment_progress_id,
                @audit_status,
                @created_by_id,
                @owner_id
            )
        `).run({
            contract_no: data.contract_no,
            supplier_id: data.supplier_id,
            supplier_name: data.supplier_name || '',
            total_amount: effectiveTotalAmount,
            goods_amount: 0,
            adjustment_amount: effectiveAdjustmentAmount,
            created_at: data.created_at,
            warranty_years: data.warranty_years ?? null,
            warranty_start_date: data.warranty_start_date ?? null,
            warranty_end_date: data.warranty_end_date ?? null,
            delivery_deadline: data.delivery_deadline ?? null,
            notes: data.notes ?? null,
            custom_fields: JSON.stringify(data.custom_fields || {}),
            payment_progress_id: 'NOT_STARTED',
            audit_status: 'DRAFT',
            created_by_id: actorId(),
            owner_id: ownerId,
        });
        contractId = Number(info.lastInsertRowid);

        if (lineDraftResult) {
            applyContractLineDrafts('PURCHASE', contractId, lineDraftResult.prepared);
        }
        syncPurchaseContractAggregates(contractId);
        recordContractVersion('PURCHASE', contractId, 'CREATE');
    });
    tx();
    return contractId;
};
app.post('/api/purchase-contracts', (req, res) => {
    try {
        const id = createPurchaseContract(req.body);
        res.json({ id, audit_status: 'DRAFT' });
    } catch (error: any) {
        if (error?.status) {
            return res.status(error.status).json({ error: error.message, details: error.details });
        }
        console.error('创建采购合同失败', error);
        res.status(500).json({ error: '创建采购合同失败' });
    }
});
app.put('/api/purchase-contracts/:id', (req, res) => {
    const id = Number(req.params.id);
    const newData = req.body;
    const oldData = db.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(id) as any;
    if (!oldData) return res.status(404).send('Not Found');
    const editBlockedMessage = getContractEditBlockMessage('PURCHASE', oldData);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }

    const parsed = purchaseContractUpdateSchema.safeParse(newData);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        return res.status(400).json({ error: getFirstValidationMessage(details), details });
    }

    try {
        const patch = parsed.data as any;
        const { lines, ...headerPatch } = patch;
        const amountViolations = validateOptionalAmount(headerPatch.adjustment_amount, {
            field: 'adjustment_amount',
            label: '调整金额',
        });
        if (amountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
        }
        const dateViolations = validatePurchaseContractDates({ ...oldData, ...headerPatch });
        if (dateViolations.length > 0) {
            return res.status(400).json({ error: dateViolations[0].message, details: dateViolations });
        }

        const customFieldsJson = headerPatch.custom_fields !== undefined
            ? JSON.stringify(headerPatch.custom_fields || {})
            : (oldData.custom_fields || '{}');

        const effectiveSupplierId = headerPatch.supplier_id !== undefined ? Number(headerPatch.supplier_id) : Number(oldData.supplier_id);
        const supplier = db.prepare('SELECT id, name, type_code FROM companies WHERE id=?').get(effectiveSupplierId) as any;
        if (!supplier) {
            return res.status(404).json({ error: '供应商不存在' });
        }
        if (String(supplier.type_code || '').toUpperCase() !== 'SUPPLIER') {
            return res.status(400).json({ error: 'supplier_id 必须指向供应商类型合作伙伴' });
        }
        if (headerPatch.supplier_id !== undefined && headerPatch.supplier_name === undefined) {
            headerPatch.supplier_name = supplier?.name || '';
        }

        const effectiveAdjustmentAmount = headerPatch.adjustment_amount !== undefined
            ? Number(headerPatch.adjustment_amount)
            : Number(oldData.adjustment_amount || 0);
        const lineDraftResult = Array.isArray(lines) && lines.length > 0
            ? prepareContractLineDrafts('PURCHASE', id, lines as ContractLineDraftPayload[])
            : null;
        const effectiveTotalAmount = lineDraftResult
            ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
            : headerPatch.total_amount !== undefined
                ? Number(headerPatch.total_amount)
                : Number(oldData.total_amount || 0);

        const contractAmountViolations = lineDraftResult
            ? validateContractTrackedAmounts('PURCHASE', id, effectiveTotalAmount)
            : validatePurchaseContractAmounts(id, effectiveTotalAmount, effectiveAdjustmentAmount);
        if (contractAmountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(contractAmountViolations), details: contractAmountViolations });
        }

        const nextPatch: any = {
            ...headerPatch,
            total_amount: effectiveTotalAmount,
            adjustment_amount: effectiveAdjustmentAmount,
        };
        if (headerPatch.warranty_years !== undefined && oldData.warranty_start_date && headerPatch.warranty_end_date === undefined) {
            const recomputed = calculateWarrantyEndDate(oldData.warranty_start_date, headerPatch.warranty_years);
            if (recomputed) nextPatch.warranty_end_date = recomputed;
        }

        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE purchase_contracts SET
                    contract_no=@contract_no,
                    supplier_id=@supplier_id,
                    supplier_name=@supplier_name,
                    total_amount=@total_amount,
                    adjustment_amount=@adjustment_amount,
                    created_at=@created_at,
                    warranty_years=@warranty_years,
                    warranty_start_date=@warranty_start_date,
                    warranty_end_date=@warranty_end_date,
                    delivery_deadline=@delivery_deadline,
                    notes=@notes,
                    custom_fields=@custom_fields
                WHERE id=@id
            `).run({ ...oldData, ...nextPatch, custom_fields: customFieldsJson, id });

            if (lineDraftResult) {
                applyContractLineDrafts('PURCHASE', id, lineDraftResult.prepared);
            }
            syncPurchaseContractAggregates(id);
            logContractChange(id, 'PURCHASE', oldData, nextPatch);

            const keyFields = ['total_amount', 'adjustment_amount', 'warranty_years', 'warranty_start_date', 'warranty_end_date', 'notes'];
            keyFields.forEach(field => {
                if (nextPatch[field] !== undefined && String(oldData[field] || '') !== String(nextPatch[field] || '')) {
                    logContractFieldChange(
                        'PURCHASE_CONTRACT',
                        id,
                        field,
                        oldData[field],
                        nextPatch[field]
                    );
                }
            });

            recordContractVersion('PURCHASE', id, 'UPDATE');
        });
        tx();
        res.json({ success: true, total_amount: effectiveTotalAmount });
    } catch (error: any) {
        if (error?.status) {
            return res.status(error.status).json({ error: error.message, details: error.details });
        }
        console.error('更新采购合同失败', error);
        res.status(500).json({ error: '更新采购合同失败' });
    }
});
app.get('/api/sales-contracts', (req, res) => {
    const rows = attachUserNames(scopeFilter('SALES_CONTRACT', db.prepare('SELECT * FROM sales_contracts ORDER BY id DESC').all() as any[]));
    // 执行状态按“合同明细行计划 vs 执行汇总”计算（正确进销存口径）
    const lineSummary = db.prepare(`
        SELECT
            contract_id,
            COALESCE(SUM(quantity), 0) as planned_quantity,
            COALESCE(SUM(shipped_quantity), 0) as executed_quantity,
            COALESCE(SUM(amount), 0) as goods_amount
        FROM sales_contract_lines
        GROUP BY contract_id
    `).all() as any[];
    const summaryMap: Record<number, { planned_quantity: number; executed_quantity: number; goods_amount: number }> = {};
    lineSummary.forEach(r => {
        summaryMap[r.contract_id] = {
            planned_quantity: Number(r.planned_quantity || 0),
            executed_quantity: Number(r.executed_quantity || 0),
            goods_amount: roundCurrencyAmount(r.goods_amount || 0),
        };
    });

    res.json(rows.map((r: any) => {
        const summary = summaryMap[r.id] || { planned_quantity: 0, executed_quantity: 0, goods_amount: 0 };
        const planned = summary.planned_quantity;
        const executed = summary.executed_quantity;
        const outbound_quantity = executed;
        const outbound_status = planned <= 0
            ? '无明细'
            : executed <= 0
                ? `未出库 0/${planned}`
                : executed >= planned
                    ? `已完成 ${executed}/${planned}`
                    : `部分出库 ${executed}/${planned}`;
        return {
            ...r,
            custom_fields: JSON.parse(r.custom_fields || '{}'),
            goods_amount: summary.goods_amount,
            adjustment_amount: roundCurrencyAmount(r.adjustment_amount || 0),
            audit_status: getContractAuditStatus(r),
            planned_quantity: planned,
            executed_quantity: executed,
            outbound_quantity,
            outbound_status
        };
    }));
});
/**
 * 新建销售合同（草稿）：接口与期初导入（backend/import）共用同一套校验与写入。
 * 不通过时抛 createHttpError（status、message、details）；写入在事务内（调用方已开事务时为保存点）。
 */
const createSalesContract = (body: unknown): number => {
    const parsed = salesContractCreateSchema.safeParse(body);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        throw createHttpError(400, getFirstValidationMessage(details), details);
    }

    const data = parsed.data as any;
    const amountViolations = validateOptionalAmount(data.adjustment_amount, {
        field: 'adjustment_amount',
        label: '调整金额',
    });
    if (amountViolations.length > 0) {
        throw createHttpError(400, getFirstRuleViolationMessage(amountViolations), amountViolations);
    }
    const dateViolations = validateSalesContractDates(data);
    if (dateViolations.length > 0) {
        throw createHttpError(400, dateViolations[0].message, dateViolations);
    }

    // 合同负责人：默认发起人；指定他人时需在职且具有合同发起人或部门负责人角色
    if (data.owner_id) {
        const ownerError = validateContractOwner(db, data.owner_id);
        if (ownerError) throw createHttpError(400, ownerError);
    }
    const ownerId = data.owner_id ?? actorId();

    if (!data.sign_company_name) {
        const customer = db.prepare('SELECT name FROM companies WHERE id=?').get(data.customer_id) as any;
        data.sign_company_name = customer?.name || '';
    }

    const customerCompany = getCustomerCompany(Number(data.customer_id));
    if (!customerCompany) {
        throw createHttpError(400, '请选择有效客户');
    }
    const terminal = getTerminalCustomerOfCompany(Number(data.customer_id), Number(data.terminal_customer_id));
    if (!terminal) {
        throw createHttpError(400, '终端客户不属于该客户或不存在');
    }
    data.terminal_customer_name = terminal.name;
    const lineDraftResult = Array.isArray(data.lines) && data.lines.length > 0
        ? prepareContractLineDrafts('SALES', null, data.lines as ContractLineDraftPayload[])
        : null;
    const effectiveAdjustmentAmount = roundCurrencyAmount(data.adjustment_amount || 0);
    const effectiveTotalAmount = lineDraftResult
        ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
        : Number(data.total_amount);

    let contractId = 0;
    const tx = db.transaction(() => {
        const info = db.prepare(`
            INSERT INTO sales_contracts (
                contract_no,
                customer_id,
                terminal_customer_id,
                terminal_customer_name,
                sign_company_name,
                project_name,
                total_amount,
                goods_amount,
                adjustment_amount,
                signed_date,
                warranty_years,
                warranty_start_date,
                warranty_end_date,
                receivable_amount,
                pending_invoice_amount,
                receive_progress_id,
                invoice_progress_id,
                audit_status,
                delivery_deadline,
                remarks,
                custom_fields,
                created_by_id,
                owner_id
            ) VALUES (
                @contract_no,
                @customer_id,
                @terminal_customer_id,
                @terminal_customer_name,
                @sign_company_name,
                @project_name,
                @total_amount,
                @goods_amount,
                @adjustment_amount,
                @signed_date,
                @warranty_years,
                @warranty_start_date,
                @warranty_end_date,
                @receivable_amount,
                @pending_invoice_amount,
                @receive_progress_id,
                @invoice_progress_id,
                @audit_status,
                @delivery_deadline,
                @remarks,
                @custom_fields,
                @created_by_id,
                @owner_id
            )
        `).run({
            contract_no: data.contract_no,
            customer_id: data.customer_id,
            terminal_customer_id: data.terminal_customer_id,
            terminal_customer_name: data.terminal_customer_name || '',
            sign_company_name: data.sign_company_name || '',
            project_name: data.project_name,
            total_amount: effectiveTotalAmount,
            goods_amount: 0,
            adjustment_amount: effectiveAdjustmentAmount,
            signed_date: data.signed_date,
            warranty_years: data.warranty_years ?? null,
            warranty_start_date: data.warranty_start_date ?? null,
            warranty_end_date: data.warranty_end_date ?? null,
            receivable_amount: effectiveTotalAmount,
            pending_invoice_amount: effectiveTotalAmount,
            receive_progress_id: 'NOT_STARTED',
            invoice_progress_id: 'NOT_STARTED',
            audit_status: 'DRAFT',
            delivery_deadline: data.delivery_deadline ?? null,
            remarks: data.remarks ?? null,
            custom_fields: JSON.stringify(data.custom_fields || {}),
            created_by_id: actorId(),
            owner_id: ownerId,
        });
        contractId = Number(info.lastInsertRowid);

        if (lineDraftResult) {
            applyContractLineDrafts('SALES', contractId, lineDraftResult.prepared);
        }
        syncSalesContractAggregates(contractId);
        recordContractVersion('SALES', contractId, 'CREATE');
    });
    tx();
    return contractId;
};
app.post('/api/sales-contracts', (req, res) => {
    try {
        const id = createSalesContract(req.body);
        res.json({ id, audit_status: 'DRAFT' });
    } catch (error: any) {
        if (error?.status) {
            return res.status(error.status).json({ error: error.message, details: error.details });
        }
        console.error('创建销售合同失败', error);
        res.status(500).json({ error: '创建销售合同失败' });
    }
});
app.put('/api/sales-contracts/:id', (req, res) => {
    const id = Number(req.params.id);
    const newData = req.body;
    const oldData = db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(id) as any;
    if (!oldData) return res.status(404).send('Not Found');
    const editBlockedMessage = getContractEditBlockMessage('SALES', oldData);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }

    const parsed = salesContractUpdateSchema.safeParse(newData);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        return res.status(400).json({ error: getFirstValidationMessage(details), details });
    }

    try {
        const patch = parsed.data as any;
        const { lines, ...headerPatch } = patch;
        const amountViolations = validateOptionalAmount(headerPatch.adjustment_amount, {
            field: 'adjustment_amount',
            label: '调整金额',
        });
        if (amountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
        }
        const dateViolations = validateSalesContractDates({ ...oldData, ...headerPatch });
        if (dateViolations.length > 0) {
            return res.status(400).json({ error: dateViolations[0].message, details: dateViolations });
        }

        const customFieldsJson = headerPatch.custom_fields !== undefined
            ? JSON.stringify(headerPatch.custom_fields || {})
            : (oldData.custom_fields || '{}');

        if (headerPatch.customer_id !== undefined && headerPatch.sign_company_name === undefined) {
            const customer = db.prepare('SELECT name FROM companies WHERE id=?').get(headerPatch.customer_id) as any;
            headerPatch.sign_company_name = customer?.name || '';
        }

        const effectiveCustomerId = headerPatch.customer_id !== undefined ? Number(headerPatch.customer_id) : Number(oldData.customer_id);
        if (headerPatch.customer_id !== undefined) {
            const customerCompany = getCustomerCompany(effectiveCustomerId);
            if (!customerCompany) {
                return res.status(400).json({ error: '请选择有效客户' });
            }
        }
        const effectiveTerminalId = headerPatch.terminal_customer_id !== undefined
            ? Number(headerPatch.terminal_customer_id)
            : Number(oldData.terminal_customer_id || 0);
        if (effectiveTerminalId) {
            const terminal = getTerminalCustomerOfCompany(effectiveCustomerId, effectiveTerminalId);
            if (!terminal) {
                return res.status(400).json({ error: '终端客户不属于该客户或不存在' });
            }
            headerPatch.terminal_customer_name = terminal.name;
        }

        const effectiveAdjustmentAmount = headerPatch.adjustment_amount !== undefined
            ? Number(headerPatch.adjustment_amount)
            : Number(oldData.adjustment_amount || 0);
        const lineDraftResult = Array.isArray(lines) && lines.length > 0
            ? prepareContractLineDrafts('SALES', id, lines as ContractLineDraftPayload[])
            : null;
        const effectiveTotalAmount = lineDraftResult
            ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
            : headerPatch.total_amount !== undefined
                ? Number(headerPatch.total_amount)
                : Number(oldData.total_amount || 0);

        const contractAmountViolations = lineDraftResult
            ? validateContractTrackedAmounts('SALES', id, effectiveTotalAmount)
            : validateSalesContractAmounts(id, effectiveTotalAmount, effectiveAdjustmentAmount);
        if (contractAmountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(contractAmountViolations), details: contractAmountViolations });
        }

        const nextPatch: any = {
            ...headerPatch,
            total_amount: effectiveTotalAmount,
            adjustment_amount: effectiveAdjustmentAmount,
        };
        if (headerPatch.warranty_years !== undefined && oldData.warranty_start_date && headerPatch.warranty_end_date === undefined) {
            const recomputed = calculateWarrantyEndDate(oldData.warranty_start_date, headerPatch.warranty_years);
            if (recomputed) nextPatch.warranty_end_date = recomputed;
        }

        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE sales_contracts SET
                    contract_no=@contract_no,
                    customer_id=@customer_id,
                    terminal_customer_id=@terminal_customer_id,
                    terminal_customer_name=@terminal_customer_name,
                    sign_company_name=@sign_company_name,
                    project_name=@project_name,
                    total_amount=@total_amount,
                    adjustment_amount=@adjustment_amount,
                    warranty_years=@warranty_years,
                    warranty_start_date=@warranty_start_date,
                    warranty_end_date=@warranty_end_date,
                    signed_date=@signed_date,
                    delivery_deadline=@delivery_deadline,
                    remarks=@remarks,
                    custom_fields=@custom_fields
                WHERE id=@id
            `).run({ ...oldData, ...nextPatch, custom_fields: customFieldsJson, id });

            if (lineDraftResult) {
                applyContractLineDrafts('SALES', id, lineDraftResult.prepared);
            }
            syncSalesContractAggregates(id);
            logContractChange(id, 'SALES', oldData, nextPatch);

            const keyFields = ['total_amount', 'adjustment_amount', 'project_name', 'delivery_deadline', 'remarks', 'warranty_years', 'warranty_start_date', 'warranty_end_date'];
            keyFields.forEach(field => {
                if (nextPatch[field] !== undefined && String(oldData[field] || '') !== String(nextPatch[field] || '')) {
                    logContractFieldChange(
                        'SALES_CONTRACT',
                        id,
                        field,
                        oldData[field],
                        nextPatch[field]
                    );
                }
            });

            recordContractVersion('SALES', id, 'UPDATE');
        });
        tx();
        res.json({ success: true, total_amount: effectiveTotalAmount });
    } catch (error: any) {
        if (error?.status) {
            return res.status(error.status).json({ error: error.message, details: error.details });
        }
        console.error('更新销售合同失败', error);
        res.status(500).json({ error: '更新销售合同失败' });
    }
});

app.put('/api/purchase-contracts/:id/audit-status', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) {
        return res.status(404).json({ error: '采购合同不存在' });
    }
    // 审批、退回、撤回等审核状态变化只能经由合同流程（S2 需求 7.4）；这里只保留作废
    if (req.body?.audit_status !== 'VOID') {
        return res.status(409).json({ error: '审核状态由合同流程变更（提交审批、审批、撤回），这里只能作废' });
    }

    const parsed = contractAuditUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        return res.status(400).json({ error: getFirstValidationMessage(details), details });
    }

    const { audit_status, reason } = parsed.data as any;
    const transitionViolations = validateContractAuditTransition(getContractAuditStatus(contract), audit_status);
    if (transitionViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(transitionViolations), details: transitionViolations });
    }

    const nextStatus = String(audit_status);
    if (nextStatus === 'APPROVED') {
        const lineSummary = getContractLineSummary('PURCHASE', contractId);
        if (lineSummary.line_count <= 0) {
            return res.status(400).json({ error: '审核通过前必须至少存在一条合同明细' });
        }

        const exactMatchViolations = validateContractAmountExactMatch(
            lineSummary.goods_amount,
            contract.total_amount,
            contract.adjustment_amount || 0
        );
        if (exactMatchViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(exactMatchViolations), details: exactMatchViolations });
        }

        const amountViolations = validatePurchaseContractAmounts(
            contractId,
            contract.total_amount,
            contract.adjustment_amount || 0
        );
        if (amountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
        }
    }

    if (nextStatus === 'VOID') {
        const lineSummary = getContractLineSummary('PURCHASE', contractId);
        const financialSummary = getPurchaseFinancialSummary(contractId);
        if (lineSummary.executed_quantity > 0) {
            return res.status(409).json({ error: '已有入库执行记录的采购合同不能作废' });
        }
        if (financialSummary.paid_amount > 0 || financialSummary.invoiced_amount > 0) {
            return res.status(409).json({ error: '已有付款或到票记录的采购合同不能作废' });
        }
    }

    const approvedAt = nextStatus === 'APPROVED' ? new Date().toISOString() : (contract.approved_at ?? null);
    const approvedBy = nextStatus === 'APPROVED' ? actorName() : (contract.approved_by ?? null);
    const approvedById = nextStatus === 'APPROVED' ? actorId() : (contract.approved_by_id ?? null);

    try {
        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE purchase_contracts
                SET audit_status = ?, approved_at = ?, approved_by = ?, approved_by_id = ?
                WHERE id = ?
            `).run(nextStatus, approvedAt, approvedBy, approvedById, contractId);

            logContractFieldChange(
                'PURCHASE_CONTRACT',
                contractId,
                'audit_status',
                getContractAuditStatus(contract),
                nextStatus
            );
            createOperationLog(
                'PURCHASE_CONTRACT',
                contractId,
                'STATUS_CHANGE',
                reason ? `审核状态变更为 ${nextStatus}，原因: ${reason}` : `审核状态变更为 ${nextStatus}`
            );
            recordContractVersion('PURCHASE', contractId, 'AUDIT_STATUS', { reason });
        });
        tx();
        flowEngine.cancelForVoid('PURCHASE', contractId);
        res.json({
            success: true,
            audit_status: nextStatus,
            approved_at: approvedAt,
            approved_by: approvedBy,
        });
    } catch (error) {
        console.error('更新采购合同审核状态失败', error);
        res.status(500).json({ error: '更新采购合同审核状态失败' });
    }
});

app.put('/api/sales-contracts/:id/audit-status', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) {
        return res.status(404).json({ error: '销售合同不存在' });
    }
    // 审批、退回、撤回等审核状态变化只能经由合同流程（S2 需求 7.4）；这里只保留作废
    if (req.body?.audit_status !== 'VOID') {
        return res.status(409).json({ error: '审核状态由合同流程变更（提交审批、审批、撤回），这里只能作废' });
    }

    const parsed = contractAuditUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
        const details = parsed.error.flatten();
        return res.status(400).json({ error: getFirstValidationMessage(details), details });
    }

    const { audit_status, reason } = parsed.data as any;
    const transitionViolations = validateContractAuditTransition(getContractAuditStatus(contract), audit_status);
    if (transitionViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(transitionViolations), details: transitionViolations });
    }

    const nextStatus = String(audit_status);
    if (nextStatus === 'APPROVED') {
        const lineSummary = getContractLineSummary('SALES', contractId);
        if (lineSummary.line_count <= 0) {
            return res.status(400).json({ error: '审核通过前必须至少存在一条合同明细' });
        }

        const exactMatchViolations = validateContractAmountExactMatch(
            lineSummary.goods_amount,
            contract.total_amount,
            contract.adjustment_amount || 0
        );
        if (exactMatchViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(exactMatchViolations), details: exactMatchViolations });
        }

        const amountViolations = validateSalesContractAmounts(
            contractId,
            contract.total_amount,
            contract.adjustment_amount || 0
        );
        if (amountViolations.length > 0) {
            return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
        }
    }

    if (nextStatus === 'VOID') {
        const lineSummary = getContractLineSummary('SALES', contractId);
        const financialSummary = getSalesFinancialSummary(contractId);
        if (lineSummary.executed_quantity > 0) {
            return res.status(409).json({ error: '已有出库执行记录的销售合同不能作废' });
        }
        if (financialSummary.received_amount > 0 || financialSummary.invoiced_amount > 0) {
            return res.status(409).json({ error: '已有收款或开票记录的销售合同不能作废' });
        }
    }

    const approvedAt = nextStatus === 'APPROVED' ? new Date().toISOString() : (contract.approved_at ?? null);
    const approvedBy = nextStatus === 'APPROVED' ? actorName() : (contract.approved_by ?? null);
    const approvedById = nextStatus === 'APPROVED' ? actorId() : (contract.approved_by_id ?? null);

    try {
        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE sales_contracts
                SET audit_status = ?, approved_at = ?, approved_by = ?, approved_by_id = ?
                WHERE id = ?
            `).run(nextStatus, approvedAt, approvedBy, approvedById, contractId);

            logContractFieldChange(
                'SALES_CONTRACT',
                contractId,
                'audit_status',
                getContractAuditStatus(contract),
                nextStatus
            );
            createOperationLog(
                'SALES_CONTRACT',
                contractId,
                'STATUS_CHANGE',
                reason ? `审核状态变更为 ${nextStatus}，原因: ${reason}` : `审核状态变更为 ${nextStatus}`
            );
            recordContractVersion('SALES', contractId, 'AUDIT_STATUS', { reason });
        });
        tx();
        flowEngine.cancelForVoid('SALES', contractId);
        // 作废：释放全部预留（S5）
        warehouse.wh.releaseExcessReservations(contractId, '合同作废', { all: true });
        res.json({
            success: true,
            audit_status: nextStatus,
            approved_at: approvedAt,
            approved_by: approvedBy,
        });
    } catch (error) {
        console.error('更新销售合同审核状态失败', error);
        res.status(500).json({ error: '更新销售合同审核状态失败' });
    }
});

// ============================================
// 合同变更（S2）：已审核合同的修改与终止走“变更单 / 终止申请”，
// 审批通过后由流程引擎调用 applyContractChange 写入；发起时先在回滚事务里预校验并算出差异。
// ============================================
const toFlowError = (error: any): never => {
    if (error instanceof FlowError) throw error;
    if (error?.status) throw new FlowError(error.status, error.message, error.details);
    throw error;
};

/** 变更单里的款项计划（S3）：在变更事务内整体保存；有款项时合计必须等于变更后的合同总额 */
const applyTermsChange = (type: ContractTypeCode, contractId: number, body: Record<string, unknown>, totalAmount: number) => {
    if (Array.isArray(body.terms)) {
        financeService.saveTerms(type, contractId, body.terms as any[]);
        createOperationLog(type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT', contractId, 'UPDATE', '变更调整款项计划');
    }
    const terms = financeService.terms(type, contractId);
    if (terms.length === 0) return;
    const violations = validateTermsTotal(terms, totalAmount);
    if (violations.length > 0) throw new FlowError(400, violations[0].message, violations);
};

const applyPurchaseContractChange = (contractId: number, body: Record<string, unknown>, opts: { reason: string; changeRequestId?: number }) => {
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) throw new FlowError(404, '采购合同不存在');
    const parsed = purchaseContractChangeSchema.safeParse({ ...body, reason: opts.reason });
    if (!parsed.success) {
        const details = parsed.error.flatten();
        throw new FlowError(400, getFirstValidationMessage(details), details);
    }
    // operator 由会话决定，从 patch 中剔除，避免被当作合同字段写入
    const { reason, operator: _ignoredOperator, lines, ...patch } = parsed.data as any;
    const amountViolations = validateOptionalAmount(patch.adjustment_amount, { field: 'adjustment_amount', label: '调整金额' });
    if (amountViolations.length > 0) throw new FlowError(400, getFirstRuleViolationMessage(amountViolations), amountViolations);
    const dateViolations = validatePurchaseContractDates({ ...contract, ...patch });
    if (dateViolations.length > 0) throw new FlowError(400, dateViolations[0].message, dateViolations);

    const customFieldsJson = patch.custom_fields !== undefined ? JSON.stringify(patch.custom_fields || {}) : (contract.custom_fields || '{}');
    const effectiveSupplierId = patch.supplier_id !== undefined ? Number(patch.supplier_id) : Number(contract.supplier_id);
    const supplier = db.prepare('SELECT id, name, type_code FROM companies WHERE id=?').get(effectiveSupplierId) as any;
    if (!supplier) throw new FlowError(404, '供应商不存在');
    if (String(supplier.type_code || '').toUpperCase() !== 'SUPPLIER') throw new FlowError(400, 'supplier_id 必须指向供应商类型合作伙伴');
    if (patch.supplier_id !== undefined && patch.supplier_name === undefined) patch.supplier_name = supplier?.name || '';

    const effectiveAdjustmentAmount = patch.adjustment_amount !== undefined ? Number(patch.adjustment_amount) : Number(contract.adjustment_amount || 0);
    let lineDraftResult: ReturnType<typeof prepareContractLineDrafts> | null = null;
    try {
        lineDraftResult = Array.isArray(lines) && lines.length > 0 ? prepareContractLineDrafts('PURCHASE', contractId, lines as ContractLineDraftPayload[]) : null;
    } catch (error) {
        toFlowError(error);
    }
    const effectiveTotalAmount = lineDraftResult
        ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
        : patch.total_amount !== undefined ? Number(patch.total_amount) : Number(contract.total_amount || 0);
    const contractAmountViolations = lineDraftResult
        ? validateContractTrackedAmounts('PURCHASE', contractId, effectiveTotalAmount)
        : validatePurchaseContractAmounts(contractId, effectiveTotalAmount, effectiveAdjustmentAmount);
    if (contractAmountViolations.length > 0) throw new FlowError(400, getFirstRuleViolationMessage(contractAmountViolations), contractAmountViolations);

    const nextPatch: any = { ...patch, total_amount: effectiveTotalAmount, adjustment_amount: effectiveAdjustmentAmount };
    if (patch.warranty_years !== undefined && contract.warranty_start_date && patch.warranty_end_date === undefined) {
        const recomputed = calculateWarrantyEndDate(contract.warranty_start_date, patch.warranty_years);
        if (recomputed) nextPatch.warranty_end_date = recomputed;
    }
    db.transaction(() => {
        db.prepare(`
            UPDATE purchase_contracts SET
                contract_no=@contract_no,
                supplier_id=@supplier_id,
                supplier_name=@supplier_name,
                total_amount=@total_amount,
                adjustment_amount=@adjustment_amount,
                created_at=@created_at,
                warranty_years=@warranty_years,
                warranty_start_date=@warranty_start_date,
                warranty_end_date=@warranty_end_date,
                delivery_deadline=@delivery_deadline,
                notes=@notes,
                custom_fields=@custom_fields
            WHERE id=@id
        `).run({ ...contract, ...nextPatch, custom_fields: customFieldsJson, id: contractId });
        if (lineDraftResult) applyContractLineDrafts('PURCHASE', contractId, lineDraftResult.prepared);
        syncPurchaseContractAggregates(contractId);
        logContractChange(contractId, 'PURCHASE', contract, nextPatch);
        ['total_amount', 'adjustment_amount', 'warranty_years', 'warranty_start_date', 'warranty_end_date', 'delivery_deadline', 'notes'].forEach((field) => {
            if (nextPatch[field] !== undefined && String(contract[field] || '') !== String(nextPatch[field] || '')) {
                logContractFieldChange('PURCHASE_CONTRACT', contractId, field, contract[field], nextPatch[field]);
            }
        });
        createOperationLog('PURCHASE_CONTRACT', contractId, 'UPDATE', `变更生效，原因: ${reason}`);
        applyTermsChange('PURCHASE', contractId, body, effectiveTotalAmount);
        recordContractVersion('PURCHASE', contractId, 'CHANGE_APPLIED', { reason, changeRequestId: opts.changeRequestId });
    })();
};

const applySalesContractChange = (contractId: number, body: Record<string, unknown>, opts: { reason: string; changeRequestId?: number }) => {
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id = ?').get(contractId) as any;
    if (!contract) throw new FlowError(404, '销售合同不存在');
    const parsed = salesContractChangeSchema.safeParse({ ...body, reason: opts.reason });
    if (!parsed.success) {
        const details = parsed.error.flatten();
        throw new FlowError(400, getFirstValidationMessage(details), details);
    }
    const { reason, operator: _ignoredOperator, lines, ...patch } = parsed.data as any;
    const amountViolations = validateOptionalAmount(patch.adjustment_amount, { field: 'adjustment_amount', label: '调整金额' });
    if (amountViolations.length > 0) throw new FlowError(400, getFirstRuleViolationMessage(amountViolations), amountViolations);

    const customFieldsJson = patch.custom_fields !== undefined ? JSON.stringify(patch.custom_fields || {}) : (contract.custom_fields || '{}');
    if (patch.customer_id !== undefined && patch.sign_company_name === undefined) {
        const customer = db.prepare('SELECT name FROM companies WHERE id=?').get(patch.customer_id) as any;
        patch.sign_company_name = customer?.name || '';
    }
    const effectiveCustomerId = patch.customer_id !== undefined ? Number(patch.customer_id) : Number(contract.customer_id);
    if (patch.customer_id !== undefined && !getCustomerCompany(effectiveCustomerId)) throw new FlowError(400, '请选择有效客户');
    const effectiveTerminalId = patch.terminal_customer_id !== undefined ? Number(patch.terminal_customer_id) : Number(contract.terminal_customer_id || 0);
    if (effectiveTerminalId) {
        const terminal = getTerminalCustomerOfCompany(effectiveCustomerId, effectiveTerminalId);
        if (!terminal) throw new FlowError(400, '终端客户不属于该客户或不存在');
        patch.terminal_customer_name = terminal.name;
    }

    const effectiveAdjustmentAmount = patch.adjustment_amount !== undefined ? Number(patch.adjustment_amount) : Number(contract.adjustment_amount || 0);
    let lineDraftResult: ReturnType<typeof prepareContractLineDrafts> | null = null;
    try {
        lineDraftResult = Array.isArray(lines) && lines.length > 0 ? prepareContractLineDrafts('SALES', contractId, lines as ContractLineDraftPayload[]) : null;
    } catch (error) {
        toFlowError(error);
    }
    const effectiveTotalAmount = lineDraftResult
        ? computeDerivedContractTotal(lineDraftResult.nextGoodsAmount, effectiveAdjustmentAmount)
        : patch.total_amount !== undefined ? Number(patch.total_amount) : Number(contract.total_amount || 0);
    const contractAmountViolations = lineDraftResult
        ? validateContractTrackedAmounts('SALES', contractId, effectiveTotalAmount)
        : validateSalesContractAmounts(contractId, effectiveTotalAmount, effectiveAdjustmentAmount);
    if (contractAmountViolations.length > 0) throw new FlowError(400, getFirstRuleViolationMessage(contractAmountViolations), contractAmountViolations);

    const nextPatch: any = { ...patch, total_amount: effectiveTotalAmount, adjustment_amount: effectiveAdjustmentAmount };
    if (patch.warranty_years !== undefined && contract.warranty_start_date && patch.warranty_end_date === undefined) {
        const recomputed = calculateWarrantyEndDate(contract.warranty_start_date, patch.warranty_years);
        if (recomputed) nextPatch.warranty_end_date = recomputed;
    }
    db.transaction(() => {
        db.prepare(`
            UPDATE sales_contracts SET
                contract_no=@contract_no,
                customer_id=@customer_id,
                terminal_customer_id=@terminal_customer_id,
                terminal_customer_name=@terminal_customer_name,
                sign_company_name=@sign_company_name,
                project_name=@project_name,
                total_amount=@total_amount,
                adjustment_amount=@adjustment_amount,
                warranty_years=@warranty_years,
                warranty_start_date=@warranty_start_date,
                warranty_end_date=@warranty_end_date,
                signed_date=@signed_date,
                delivery_deadline=@delivery_deadline,
                remarks=@remarks,
                custom_fields=@custom_fields
            WHERE id=@id
        `).run({ ...contract, ...nextPatch, custom_fields: customFieldsJson, id: contractId });
        if (lineDraftResult) applyContractLineDrafts('SALES', contractId, lineDraftResult.prepared);
        syncSalesContractAggregates(contractId);
        logContractChange(contractId, 'SALES', contract, nextPatch);
        ['total_amount', 'adjustment_amount', 'project_name', 'delivery_deadline', 'remarks', 'warranty_years', 'warranty_start_date', 'warranty_end_date'].forEach((field) => {
            if (nextPatch[field] !== undefined && String(contract[field] || '') !== String(nextPatch[field] || '')) {
                logContractFieldChange('SALES_CONTRACT', contractId, field, contract[field], nextPatch[field]);
            }
        });
        createOperationLog('SALES_CONTRACT', contractId, 'UPDATE', `变更生效，原因: ${reason}`);
        applyTermsChange('SALES', contractId, body, effectiveTotalAmount);
        recordContractVersion('SALES', contractId, 'CHANGE_APPLIED', { reason, changeRequestId: opts.changeRequestId });
    })();
};

const applyContractChange = (type: ContractTypeCode, contractId: number, body: Record<string, unknown>, opts: { reason: string; changeRequestId?: number }) =>
    type === 'PURCHASE' ? applyPurchaseContractChange(contractId, body, opts) : applySalesContractChange(contractId, body, opts);

/** 发起变更 / 终止：kind=TERMINATE 为终止申请，其余为变更单 */
const createContractChangeRoute = (type: ContractTypeCode) => (req: express.Request, res: express.Response) => {
    const contractId = Number(req.params.id);
    try {
        const { kind, reason, ...body } = (req.body || {}) as Record<string, any>;
        const crId = flowEngine.createChangeRequest(type, contractId, {
            kind: kind === 'TERMINATE' ? 'TERMINATE' : 'MODIFY',
            reason: typeof reason === 'string' ? reason : '',
            body,
        });
        flowEngine.flushRechecks();
        const contract = db.prepare(`SELECT audit_status FROM ${getContractTableName(type)} WHERE id = ?`).get(contractId) as any;
        const cr = db.prepare('SELECT id, change_no, kind, status, apply_error FROM contract_change_requests WHERE id = ?').get(crId) as any;
        res.json({ success: true, change_request: cr, audit_status: getContractAuditStatus(contract) });
    } catch (error: any) {
        flowEngine.pendingRecheck.clear();
        if (error instanceof FlowError || error?.status) {
            return res.status(error.status).json({ error: error.message, details: error.details });
        }
        console.error('发起合同变更失败', error);
        res.status(500).json({ error: '发起合同变更失败' });
    }
};

app.post('/api/purchase-contracts/:id/change', createContractChangeRoute('PURCHASE'));
app.post('/api/sales-contracts/:id/change', createContractChangeRoute('SALES'));

app.get('/api/purchase-contracts/:id/versions', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM purchase_contracts WHERE id = ?').get(contractId);
    if (!contract) {
        return res.status(404).json({ error: '采购合同不存在' });
    }
    res.json(listContractVersions('PURCHASE', contractId));
});

app.get('/api/sales-contracts/:id/versions', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM sales_contracts WHERE id = ?').get(contractId);
    if (!contract) {
        return res.status(404).json({ error: '销售合同不存在' });
    }
    res.json(listContractVersions('SALES', contractId));
});

app.get('/api/contract-logs/:id', (req, res) => {
    const rows = db.prepare('SELECT * FROM contract_logs WHERE contract_id = ? ORDER BY change_time DESC').all(req.params.id) as any[];
    // 该接口按合同 ID 查询、不区分类型：逐条按其合同是否可见过滤
    const visible = rows.filter((row) => {
        const table = row.contract_type === 'SALES' ? 'sales_contracts' : 'purchase_contracts';
        const contract = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.contract_id);
        return contract && scopeCanSee(row.contract_type === 'SALES' ? 'SALES_CONTRACT' : 'PURCHASE_CONTRACT', contract);
    });
    res.json(visible);
});

// ============================================
// PURCHASE CONTRACT LINES API
// ============================================

// GET - List all lines for a purchase contract
app.get('/api/purchase-contracts/:id/lines', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM purchase_contracts WHERE id=?').get(contractId);
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    
    const rows = db.prepare('SELECT * FROM purchase_contract_lines WHERE contract_id = ? ORDER BY id ASC').all(contractId);
    res.json(rows);
});

// POST - Add a new line to a purchase contract
app.post('/api/purchase-contracts/:id/lines', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('PURCHASE', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const parsed = contractLineCreateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }

    const { product_model_id, product_name, quantity, unit_price } = parsed.data as any;
    const product = db.prepare('SELECT id, model_name FROM products WHERE id=?').get(product_model_id) as any;
    if (!product) {
        return res.status(404).json({ error: '产品型号不存在' });
    }
    
    // Get product name if not provided
    let finalProductName = product_name;
    if (!finalProductName) {
        finalProductName = product?.model_name || '';
    }
    
    const amount = calculateLineAmount(quantity, unit_price);
    const lineSummary = getContractLineSummary('PURCHASE', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, amount]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let lineId = 0;
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            const info = db.prepare(`
                INSERT INTO purchase_contract_lines (contract_id, product_model_id, product_name, quantity, unit_price, amount, delivered_quantity)
                VALUES (?, ?, ?, ?, ?, ?, 0)
            `).run(contractId, product_model_id, finalProductName, quantity, unit_price, amount);
            lineId = Number(info.lastInsertRowid);
            const aggregates = syncPurchaseContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('PURCHASE', contractId, 'LINE_ADD');
        });
        tx();
        res.json({ id: lineId, amount, goods_amount: goodsAmount });
    } catch (error) {
        console.error('新增采购合同明细失败', error);
        res.status(500).json({ error: '新增采购合同明细失败' });
    }
});

// PUT - Update a line in a purchase contract
app.put('/api/purchase-contracts/:id/lines/:lineId', (req, res) => {
    const contractId = Number(req.params.id);
    const lineId = Number(req.params.lineId);
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('PURCHASE', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const line = db.prepare('SELECT * FROM purchase_contract_lines WHERE id=? AND contract_id=?').get(lineId, contractId) as any;
    if (!line) return res.status(404).json({ error: '合同明细行不存在' });
    
    // Check if line has delivered items - cannot modify if so
    if (line.delivered_quantity > 0) {
        return res.status(409).json({ error: '该明细行已有入库记录，无法修改' });
    }
    
    const parsed = contractLineUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { product_model_id, product_name, quantity, unit_price } = parsed.data as any;
    
    const newQuantity = quantity !== undefined ? quantity : line.quantity;
    const newUnitPrice = unit_price !== undefined ? unit_price : line.unit_price;
    const newProductModelId = product_model_id !== undefined ? product_model_id : line.product_model_id;
    const product = db.prepare('SELECT id, model_name FROM products WHERE id=?').get(newProductModelId) as any;
    if (!product) {
        return res.status(404).json({ error: '产品型号不存在' });
    }
    
    // Get product name if product changed and name not provided
    let newProductName = product_name;
    if (product_model_id !== undefined && !product_name) {
        newProductName = product?.model_name || line.product_name;
    } else if (!newProductName) {
        newProductName = line.product_name;
    }
    
    const newAmount = calculateLineAmount(newQuantity, newUnitPrice);
    const lineSummary = getContractLineSummary('PURCHASE', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, -Number(line.amount || 0), newAmount]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE purchase_contract_lines 
                SET product_model_id=?, product_name=?, quantity=?, unit_price=?, amount=?
                WHERE id=?
            `).run(newProductModelId, newProductName, newQuantity, newUnitPrice, newAmount, lineId);

            const aggregates = syncPurchaseContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('PURCHASE', contractId, 'LINE_UPDATE');
        });
        tx();
        res.json({ success: true, amount: newAmount, goods_amount: goodsAmount });
    } catch (error) {
        console.error('更新采购合同明细失败', error);
        res.status(500).json({ error: '更新采购合同明细失败' });
    }
});

// DELETE - Remove a line from a purchase contract
app.delete('/api/purchase-contracts/:id/lines/:lineId', (req, res) => {
    const contractId = Number(req.params.id);
    const lineId = Number(req.params.lineId);
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('PURCHASE', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const line = db.prepare('SELECT * FROM purchase_contract_lines WHERE id=? AND contract_id=?').get(lineId, contractId) as any;
    if (!line) return res.status(404).json({ error: '合同明细行不存在' });
    
    // Check if line has delivered items - cannot delete if so
    if (line.delivered_quantity > 0) {
        return res.status(409).json({ error: '该明细行已有入库记录，无法删除' });
    }

    const lineSummary = getContractLineSummary('PURCHASE', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, -Number(line.amount || 0)]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            db.prepare('DELETE FROM purchase_contract_lines WHERE id=?').run(lineId);
            const aggregates = syncPurchaseContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('PURCHASE', contractId, 'LINE_DELETE');
        });
        tx();
        res.json({ success: true, goods_amount: goodsAmount });
    } catch (error) {
        console.error('删除采购合同明细失败', error);
        res.status(500).json({ error: '删除采购合同明细失败' });
    }
});

// ============================================
// SALES CONTRACT LINES API
// ============================================

// GET - List all lines for a sales contract
app.get('/api/sales-contracts/:id/lines', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM sales_contracts WHERE id=?').get(contractId);
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    
    const rows = db.prepare('SELECT * FROM sales_contract_lines WHERE contract_id = ? ORDER BY id ASC').all(contractId);
    res.json(rows);
});

// POST - Add a new line to a sales contract
app.post('/api/sales-contracts/:id/lines', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('SALES', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const parsed = contractLineCreateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { product_model_id, product_name, quantity, unit_price } = parsed.data as any;
    const product = db.prepare('SELECT id, model_name FROM products WHERE id=?').get(product_model_id) as any;
    if (!product) {
        return res.status(404).json({ error: '产品型号不存在' });
    }
    
    // Get product name if not provided
    let finalProductName = product_name;
    if (!finalProductName) {
        finalProductName = product?.model_name || '';
    }
    
    const amount = calculateLineAmount(quantity, unit_price);
    const lineSummary = getContractLineSummary('SALES', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, amount]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let lineId = 0;
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            const info = db.prepare(`
                INSERT INTO sales_contract_lines (contract_id, product_model_id, product_name, quantity, unit_price, amount, shipped_quantity)
                VALUES (?, ?, ?, ?, ?, ?, 0)
            `).run(contractId, product_model_id, finalProductName, quantity, unit_price, amount);
            lineId = Number(info.lastInsertRowid);
            const aggregates = syncSalesContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('SALES', contractId, 'LINE_ADD');
        });
        tx();
        res.json({ id: lineId, amount, goods_amount: goodsAmount });
    } catch (error) {
        console.error('新增销售合同明细失败', error);
        res.status(500).json({ error: '新增销售合同明细失败' });
    }
});

// PUT - Update a line in a sales contract
app.put('/api/sales-contracts/:id/lines/:lineId', (req, res) => {
    const contractId = Number(req.params.id);
    const lineId = Number(req.params.lineId);
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('SALES', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const line = db.prepare('SELECT * FROM sales_contract_lines WHERE id=? AND contract_id=?').get(lineId, contractId) as any;
    if (!line) return res.status(404).json({ error: '合同明细行不存在' });
    
    // Check if line has shipped items - cannot modify if so
    if (line.shipped_quantity > 0) {
        return res.status(409).json({ error: '该明细行已有发货记录，无法修改' });
    }
    
    const parsed = contractLineUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { product_model_id, product_name, quantity, unit_price } = parsed.data as any;
    
    const newQuantity = quantity !== undefined ? quantity : line.quantity;
    const newUnitPrice = unit_price !== undefined ? unit_price : line.unit_price;
    const newProductModelId = product_model_id !== undefined ? product_model_id : line.product_model_id;
    const product = db.prepare('SELECT id, model_name FROM products WHERE id=?').get(newProductModelId) as any;
    if (!product) {
        return res.status(404).json({ error: '产品型号不存在' });
    }
    
    // Get product name if product changed and name not provided
    let newProductName = product_name;
    if (product_model_id !== undefined && !product_name) {
        newProductName = product?.model_name || line.product_name;
    } else if (!newProductName) {
        newProductName = line.product_name;
    }
    
    const newAmount = calculateLineAmount(newQuantity, newUnitPrice);
    const lineSummary = getContractLineSummary('SALES', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, -Number(line.amount || 0), newAmount]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            db.prepare(`
                UPDATE sales_contract_lines 
                SET product_model_id=?, product_name=?, quantity=?, unit_price=?, amount=?
                WHERE id=?
            `).run(newProductModelId, newProductName, newQuantity, newUnitPrice, newAmount, lineId);

            const aggregates = syncSalesContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('SALES', contractId, 'LINE_UPDATE');
        });
        tx();
        res.json({ success: true, amount: newAmount, goods_amount: goodsAmount });
    } catch (error) {
        console.error('更新销售合同明细失败', error);
        res.status(500).json({ error: '更新销售合同明细失败' });
    }
});

// DELETE - Remove a line from a sales contract
app.delete('/api/sales-contracts/:id/lines/:lineId', (req, res) => {
    const contractId = Number(req.params.id);
    const lineId = Number(req.params.lineId);
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    const editBlockedMessage = getContractEditBlockMessage('SALES', contract);
    if (editBlockedMessage) {
        return res.status(409).json({ error: editBlockedMessage });
    }
    
    const line = db.prepare('SELECT * FROM sales_contract_lines WHERE id=? AND contract_id=?').get(lineId, contractId) as any;
    if (!line) return res.status(404).json({ error: '合同明细行不存在' });
    
    // Check if line has shipped items - cannot delete if so
    if (line.shipped_quantity > 0) {
        return res.status(409).json({ error: '该明细行已有发货记录，无法删除' });
    }

    const lineSummary = getContractLineSummary('SALES', contractId);
    const nextGoodsAmount = calculateAmountTotal([lineSummary.goods_amount, -Number(line.amount || 0)]);
    const amountViolations = validateContractLineAmountWithinTotal(
        nextGoodsAmount,
        contract.total_amount,
        contract.adjustment_amount || 0
    );
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: getFirstRuleViolationMessage(amountViolations), details: amountViolations });
    }
    
    try {
        let goodsAmount = nextGoodsAmount;
        const tx = db.transaction(() => {
            db.prepare('DELETE FROM sales_contract_lines WHERE id=?').run(lineId);
            const aggregates = syncSalesContractAggregates(contractId);
            goodsAmount = aggregates?.goods_amount || nextGoodsAmount;
            recordContractVersion('SALES', contractId, 'LINE_DELETE');
        });
        tx();
        res.json({ success: true, goods_amount: goodsAmount });
    } catch (error) {
        console.error('删除销售合同明细失败', error);
        res.status(500).json({ error: '删除销售合同明细失败' });
    }
});

// 4. CONTRACT STOCK MOVEMENTS (INBOUND / OUTBOUND BASED ON SN)
app.get('/api/stock-documents', (req, res) => {
    const contractId = req.query.contractId as string | undefined;
    const contractType = req.query.contractType as string | undefined;
    const direction = req.query.direction as string | undefined;
    const businessType = req.query.businessType as string | undefined;
    const companyId = req.query.companyId as string | undefined;
    const terminalCustomerId = req.query.terminalCustomerId as string | undefined;

    let sql = 'SELECT * FROM stock_documents WHERE 1=1';
    const params: any[] = [];

    if (contractId) {
        sql += ' AND contract_id = ?';
        params.push(Number(contractId));
    }
    if (contractType) {
        sql += ' AND contract_type = ?';
        params.push(contractType);
    }
    if (direction) {
        sql += ' AND direction = ?';
        params.push(direction);
    }
    if (businessType) {
        sql += ' AND business_type = ?';
        params.push(businessType);
    }
    if (companyId) {
        sql += ' AND company_id = ?';
        params.push(Number(companyId));
    }
    if (terminalCustomerId) {
        sql += ' AND terminal_customer_id = ?';
        params.push(Number(terminalCustomerId));
    }

    sql += ' ORDER BY movement_date DESC, id DESC';
    const rows = scopeFilter('STOCK_DOCUMENT', db.prepare(sql).all(...params) as any[]);
    res.json(rows);
});

// 单据详情：包含单据行与 SN 明细（用于追溯）
app.get('/api/stock-documents/:id', (req, res) => {
    const docId = Number(req.params.id);
    if (!docId) return res.status(400).json({ error: '单据ID非法' });

    const doc = db.prepare('SELECT * FROM stock_documents WHERE id=?').get(docId) as any;
    if (!doc) return res.status(404).json({ error: '单据不存在' });

    const lines = db.prepare(`
        SELECT * FROM stock_document_lines
        WHERE document_id = ?
        ORDER BY id ASC
    `).all(docId) as any[];

    const lineIds = lines.map(l => Number(l.id)).filter(Boolean);
    const itemsMap = new Map<number, string[]>();

    if (lineIds.length > 0) {
        const placeholders = lineIds.map(() => '?').join(',');
        const items = db.prepare(`
            SELECT * FROM stock_document_line_items
            WHERE document_line_id IN (${placeholders})
            ORDER BY id ASC
        `).all(...lineIds) as any[];

        items.forEach((it: any) => {
            const lineId = Number(it.document_line_id);
            if (!itemsMap.has(lineId)) itemsMap.set(lineId, []);
            itemsMap.get(lineId)!.push(String(it.serial_number));
        });
    }

    res.json({
        ...doc,
        lines: lines.map(l => ({
            ...l,
            serial_numbers: itemsMap.get(Number(l.id)) || [],
        })),
    });
});

/** 仓储接口里的 FlowError 转成 HTTP 响应（S5 起入库、出库经库存账写入） */
const sendStockError = (res: any, e: any, fallback: string) => {
    if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
    console.error(fallback, e);
    return res.status(500).json({ error: fallback });
};

// 采购入库、销售出库：逐行校验与写库存在 backend/stock/contractExec.ts；单行接口（手机端、旧页面）与整单接口共用
const contractExec = new ContractStockExec({
    db,
    warehouse: () => warehouse,
    operationalBlock: (type, contract, operation) => getContractOperationalBlockMessage(type, contract, operation),
    onShipped: (serials) => site.profiles.onShipped(serials),
    recheck: (type, id) => flowEngine.recheckAuto(type, id),
});

app.post('/api/purchase-contracts/:id/inbound', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        contractExec.requireContract('PURCHASE', contractId, '入库');
        const parsed = purchaseInboundSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
        const r = contractExec.purchaseInbound(contractId, { lines: [parsed.data as any] });
        res.json({ success: true, count: r.count, doc_no: r.doc_no, doc_id: r.doc_id, inspection: r.inspection });
    } catch (e: any) {
        sendStockError(res, e, '采购入库失败');
    }
});

// 整单入库（WP4）：一次提交合同的多行，一张多行入库单；任一行不通过整单不写
app.post('/api/purchase-contracts/:id/inbound-batch', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        contractExec.requireContract('PURCHASE', contractId, '入库');
        const parsed = stockExecBatchSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
        res.json(contractExec.purchaseInbound(contractId, parsed.data as any, { batch: true }));
    } catch (e: any) {
        sendStockError(res, e, '采购入库失败');
    }
});

app.post('/api/sales-contracts/:id/outbound', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        contractExec.requireContract('SALES', contractId, '出库');
        const parsed = salesOutboundSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
        const r = contractExec.salesOutbound(contractId, { lines: [parsed.data as any] });
        res.json({ success: true, count: r.count, doc_no: r.doc_no, doc_id: r.doc_id });
    } catch (e: any) {
        sendStockError(res, e, '销售出库失败');
    }
});

// 整单出库（WP4）：一次提交合同的多行，一张多行出库单；任一行不通过整单不写
app.post('/api/sales-contracts/:id/outbound-batch', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        contractExec.requireContract('SALES', contractId, '出库');
        const parsed = stockExecBatchSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
        res.json(contractExec.salesOutbound(contractId, parsed.data as any, { batch: true }));
    } catch (e: any) {
        sendStockError(res, e, '销售出库失败');
    }
});

// 5. DEVICES
// 列表；设备选择（WP4）用的筛选：仓库 warehouse_id、库位 bin_id（0 = 不分库位）、available=1 所在仓库计入可用、
// unreserved=1 未被预留（for_contract_id 合同自己的预留不算）、order=fifo 按入库先后；每行带仓库、库位、预留合同
app.get('/api/devices', (req, res) => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const offset = (page - 1) * limit;
    const search = req.query.q as string;
    const status = req.query.status as string;
    const productModelId = req.query.product_model_id as string;
    const warehouseId = Number(req.query.warehouse_id) || null;
    // 未启用库位管理：不按库位筛选、不返回库位编码
    const binsOn = warehouse.ledger.binsEnabled();
    const binId = binsOn && req.query.bin_id !== undefined && req.query.bin_id !== '' ? Number(req.query.bin_id) : null;
    const forContractId = Number(req.query.for_contract_id) || null;

    // 数据范围：设备按关联采购 / 销售合同是否可见判定
    const scope = deviceScopeSql('d');
    const from = `FROM devices d
        LEFT JOIN warehouses w ON w.id = d.warehouse_id
        LEFT JOIN warehouse_bins b ON b.id = d.bin_id AND d.bin_id > 0
        LEFT JOIN stock_reservations r ON r.serial_number = d.serial_number AND r.status = 'ACTIVE'
        LEFT JOIN sales_contracts rc ON rc.id = r.contract_id
        WHERE ${scope.sql}`;
    let where = '';
    const params: any[] = [...scope.params];

    if (search) {
        const like = `%${search}%`;
        where += ' AND (d.serial_number LIKE ? OR d.model_name LIKE ? OR d.model_code LIKE ? OR w.name LIKE ? OR b.code LIKE ?)';
        params.push(like, like, like, like, like);
    }
    if (status && status !== 'ALL') {
        where += ' AND d.status_id = ?';
        params.push(status);
    }
    if (productModelId) {
        where += ' AND d.product_model_id = ?';
        params.push(Number(productModelId));
    }
    if (warehouseId) {
        where += ' AND d.warehouse_id = ?';
        params.push(warehouseId);
    }
    if (binId !== null && Number.isFinite(binId)) {
        where += ' AND COALESCE(d.bin_id, 0) = ?';
        params.push(binId);
    }
    if (req.query.available === '1') where += ' AND COALESCE(w.counts_available, 1) = 1';
    if (req.query.unreserved === '1') {
        where += ' AND (r.id IS NULL OR r.contract_id IS ?)';
        params.push(forContractId);
    }

    const order = req.query.order === 'fifo'
        ? ` ORDER BY COALESCE(d.inbound_at, '') ASC, d.serial_number ASC`
        : ' ORDER BY d.id DESC';
    const totalResult = db.prepare(`SELECT count(*) as count ${from}${where}`).get(...params) as any;
    const rows = db.prepare(`
        SELECT d.*, w.name AS warehouse_name, w.type AS warehouse_type, COALESCE(w.counts_available, 1) AS warehouse_counts_available,
            b.code AS bin_code, r.contract_id AS reserved_for, rc.contract_no AS reserved_contract_no
        ${from}${where}${order} LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    res.json({
        data: rows.map((r: any) => ({ ...r, bin_code: binsOn ? r.bin_code : null, warehouse_counts_available: Boolean(r.warehouse_counts_available), custom_fields: JSON.parse(r.custom_fields || '{}') })),
        total: totalResult ? totalResult.count : 0,
        page, limit
    });
});
app.put('/api/devices/:id', (req, res) => {
    const deviceId = Number(req.params.id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
        return res.status(400).json({ error: '设备ID非法' });
    }

    const device = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId) as any;
    if (!device) {
        return res.status(404).json({ error: '设备不存在' });
    }

    const data = (req.body || {}) as Record<string, unknown>;
    const violations = validateDeviceUpdatePayload(data);
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    const location = typeof data.location === 'string' ? data.location : null;
    const customFields =
        data.custom_fields && typeof data.custom_fields === 'object' && !Array.isArray(data.custom_fields)
            ? data.custom_fields
            : {};

    db.prepare('UPDATE devices SET location=?, custom_fields=? WHERE id=?').run(
        location,
        JSON.stringify(customFields),
        deviceId
    );
    res.json({success: true});
});
/** 设备生命周期时间线：出入库与冲红、维修（含重新打开）、退货、借出与归还、位置变更 */
const buildDeviceHistory = (sn: string) => {
    const events: any[] = [];
    
    const device = db.prepare('SELECT * FROM devices WHERE serial_number=?').get(sn) as any;
    // 出入库与冲红按单据列出（冲红后重新入库的履历完整保留）
    const DOC_EVENTS: Record<string, { title: string; type: string }> = {
        PURCHASE_IN: { title: '采购入库', type: 'INBOUND' },
        SALES_OUT: { title: '销售出库', type: 'OUTBOUND' },
        PURCHASE_IN_REVERSAL: { title: '入库冲红', type: 'REVERSAL' },
        SALES_OUT_REVERSAL: { title: '出库冲红', type: 'REVERSAL' },
    };
    const docs = db.prepare(`
        SELECT s.id, s.doc_no, s.business_type, s.movement_date, s.company_name, s.reversal_reason, l.warehouse
        FROM stock_document_line_items i
        JOIN stock_document_lines l ON l.id = i.document_line_id
        JOIN stock_documents s ON s.id = l.document_id
        WHERE i.serial_number = ? ORDER BY s.id
    `).all(sn) as any[];
    docs.forEach(d => {
        const meta = DOC_EVENTS[d.business_type] ?? { title: movementTypeLabel(String(d.business_type).replace(/_REVERSAL$/, '')) + (String(d.business_type).endsWith('_REVERSAL') ? '冲红' : ''), type: String(d.business_type).endsWith('_REVERSAL') ? 'REVERSAL' : 'MOVEMENT' };
        const parts = [d.doc_no, d.warehouse ? `仓库: ${d.warehouse}` : '', d.company_name || '', d.reversal_reason ? `原因: ${d.reversal_reason}` : ''].filter(Boolean);
        events.push({ date: d.movement_date, title: meta.title, description: parts.join('，'), type: meta.type, seq: d.id });
    });
    if (device && docs.length === 0) events.push({ date: device.install_date, title: '设备入库', description: `初始入库, 位置: ${device.location}`, type: 'INBOUND' });
    
    const repairs = db.prepare('SELECT * FROM repair_tickets WHERE device_sn=?').all(sn) as any[];
    const SOURCE_LABEL: Record<string, string> = { PUBLIC_SCAN: '扫码报修', MOBILE: '手机报修', PROXY: '代录报修' };
    repairs.forEach(r => events.push({
        date: r.reported_at ?? r.created_at,
        title: `维修工单 ${r.ticket_no}`,
        description: `${r.status_name}${SOURCE_LABEL[r.source] ? `（${SOURCE_LABEL[r.source]}）` : ''}: ${r.issue_description}${r.result_notes && r.status_id === 'COMPLETED' ? `；结果：${r.result_notes}` : ''}`,
        type: 'REPAIR',
    }));
    if (repairs.length) {
        const reopenLogs = db.prepare(`SELECT * FROM operation_logs WHERE entity_type = 'REPAIR_TICKET' AND action = 'REOPEN' AND entity_id IN (${repairs.map(() => '?').join(',')})`).all(...repairs.map((r) => r.id)) as any[];
        reopenLogs.forEach(l => events.push({ date: l.created_at, title: '维修重新打开', description: `${repairs.find((r) => r.id === l.entity_id)?.ticket_no ?? ''} ${l.description}`, type: 'REPAIR' }));
    }

    const returns = db.prepare('SELECT * FROM return_orders WHERE device_sn=?').all(sn) as any[];
    returns.forEach(r => events.push({ date: r.created_at, title: 'RMA退货', description: `${r.rma_no ?? ''} ${r.type === 'REFUND' ? '退款' : r.type === 'REPLACEMENT' ? '换货' : r.type} - ${r.reason}${r.status === 'CANCELLED' ? `（已取消：${r.cancel_reason ?? ''}）` : ''}`.trim(), type: 'RMA' }));

    const loans = db.prepare('SELECT * FROM loan_orders WHERE device_sn_list LIKE ?').all(`%"${sn}"%`) as any[];
    loans.forEach(l => {
        events.push({ date: l.start_date, title: '设备借出', description: `${l.loan_no ?? ''} 借用方: ${l.borrower_name}`, type: 'LOAN' });
        if (l.return_date) events.push({ date: l.return_date, title: '借出归还', description: `${l.loan_no ?? ''} 已归还入库`, type: 'LOAN' });
    });

    if (device) {
        const moves = db.prepare(`SELECT * FROM operation_logs WHERE entity_type = 'DEVICE' AND entity_id = ? AND field_name = 'location' ORDER BY id`).all(device.id) as any[];
        moves.forEach(l => events.push({ date: l.created_at, title: '位置变更', description: l.description || `${l.old_value || '未填写'} → ${l.new_value}`, type: 'LOCATION', operator: l.operator }));
    }

    return events.sort((a,b) => (new Date(b.date).getTime() - new Date(a.date).getTime()) || ((b.seq ?? 0) - (a.seq ?? 0)));
};

app.get('/api/device-history/:sn', (req, res) => {
    res.json(buildDeviceHistory(req.params.sn));
});

// 8. INVENTORY & STATS
app.get('/api/inventory', (req, res) => {
    // 按产品、仓库汇总在库：序列号设备 + 数量物料余额（S5 仓库主数据）
    const rows = db.prepare(`
        SELECT t.product_model_id, p.model_name, p.model_code, w.name AS warehouse, t.warehouse_id, w.type AS warehouse_type, p.standard_price, SUM(t.quantity) AS quantity
        FROM (
            SELECT product_model_id, warehouse_id, COUNT(*) AS quantity FROM devices WHERE status_id = 'STOCK' GROUP BY product_model_id, warehouse_id
            UNION ALL
            SELECT product_id, warehouse_id, SUM(quantity) FROM stock_balances GROUP BY product_id, warehouse_id HAVING SUM(quantity) > 0
        ) t
        LEFT JOIN products p ON p.id = t.product_model_id
        LEFT JOIN warehouses w ON w.id = t.warehouse_id
        GROUP BY t.product_model_id, t.warehouse_id
    `).all();
    
    // Calculate total value
    const result = rows.map((r: any) => ({
        ...r,
        total_value: (r.standard_price || 0) * r.quantity
    }));
    
    res.json(result);
});
app.get('/api/movements', (req, res) => {
    res.json(db.prepare('SELECT * FROM stock_movements ORDER BY id DESC').all());
});

// Customer + terminal customer consumable inventory (derived)
app.get('/api/customer-terminal-consumables/inventory', (req, res) => {
    const companyId = Number(req.query.companyId);
    const terminalCustomerId = Number(req.query.terminalCustomerId);
    const productModelId = req.query.productModelId !== undefined ? Number(req.query.productModelId) : undefined;

    if (!Number.isInteger(companyId) || companyId <= 0) {
        return res.status(400).json({ error: 'companyId 为必填且必须为正整数' });
    }
    if (!Number.isInteger(terminalCustomerId) || terminalCustomerId <= 0) {
        return res.status(400).json({ error: 'terminalCustomerId 为必填且必须为正整数' });
    }

    const customer = getCustomerCompany(companyId);
    if (!customer) {
        return res.status(400).json({ error: '请选择有效客户' });
    }
    const terminal = getTerminalCustomerOfCompany(companyId, terminalCustomerId);
    if (!terminal) {
        return res.status(400).json({ error: '终端客户不属于该客户或不存在' });
    }

    const where: string[] = ['company_id = ?', 'terminal_customer_id = ?'];
    const params: any[] = [companyId, terminalCustomerId];

    if (productModelId !== undefined && Number.isInteger(productModelId) && productModelId > 0) {
        where.push('product_model_id = ?');
        params.push(productModelId);
    }

    const sql = `
        SELECT
            company_id,
            MAX(company_name) as company_name,
            terminal_customer_id,
            MAX(terminal_customer_name) as terminal_customer_name,
            product_model_id,
            MAX(model_name) as model_name,
            SUM(-quantity) as quantity
        FROM stock_movements
        WHERE ${where.join(' AND ')}
        GROUP BY company_id, terminal_customer_id, product_model_id
        HAVING SUM(-quantity) != 0
        ORDER BY product_model_id ASC
    `;

    const rows = db.prepare(sql).all(...params);
    res.json(rows);
});

app.get('/api/customer-terminal-consumables/movements', (req, res) => {
    const companyId = Number(req.query.companyId);
    const terminalCustomerId = Number(req.query.terminalCustomerId);
    const productModelId = req.query.productModelId !== undefined ? Number(req.query.productModelId) : undefined;
    const from = req.query.from ? String(req.query.from) : undefined;
    const to = req.query.to ? String(req.query.to) : undefined;

    if (!Number.isInteger(companyId) || companyId <= 0) {
        return res.status(400).json({ error: 'companyId 为必填且必须为正整数' });
    }
    if (!Number.isInteger(terminalCustomerId) || terminalCustomerId <= 0) {
        return res.status(400).json({ error: 'terminalCustomerId 为必填且必须为正整数' });
    }

    const where: string[] = ['company_id = ?', 'terminal_customer_id = ?'];
    const params: any[] = [companyId, terminalCustomerId];

    if (productModelId !== undefined && Number.isInteger(productModelId) && productModelId > 0) {
        where.push('product_model_id = ?');
        params.push(productModelId);
    }
    if (from) {
        where.push('movement_date >= ?');
        params.push(from);
    }
    if (to) {
        where.push('movement_date <= ?');
        params.push(to);
    }

    const rows = db.prepare(`
        SELECT * FROM stock_movements
        WHERE ${where.join(' AND ')}
        ORDER BY movement_date DESC, id DESC
    `).all(...params);

    res.json(rows);
});

app.get('/api/stats', (req, res) => {
    const totalInventoryCount = db.prepare("SELECT COUNT(*) as c FROM devices WHERE status_id='STOCK'").get() as any;
    const activeLoans = db.prepare("SELECT COUNT(*) as c FROM loan_orders WHERE status='ACTIVE'").get() as any;
    const pendingReturns = db.prepare("SELECT COUNT(*) as c FROM return_orders WHERE status IN ('PENDING', 'RECEIVED')").get() as any;
    // 低库存型号数：当前在库数量为 0 的型号
    const lowStockItems = db.prepare(`
        SELECT COUNT(*) as c FROM (
            SELECT p.id, COUNT(d.id) as stock_count
            FROM products p
            LEFT JOIN devices d ON d.product_model_id = p.id AND d.status_id='STOCK'
            GROUP BY p.id
            HAVING stock_count = 0
        )
    `).get() as any;

    // 近6个月库存流转（按 stock_movements 统计，quantity>0 为入库，<0 为出库）
    const movementRows = db.prepare(`
        SELECT strftime('%Y-%m', movement_date) as ym,
               SUM(CASE WHEN quantity > 0 THEN quantity ELSE 0 END) as inbound,
               SUM(CASE WHEN quantity < 0 THEN -quantity ELSE 0 END) as outbound
        FROM stock_movements
        WHERE movement_date >= date('now','start of month','-5 months') AND COALESCE(internal, 0) = 0
        GROUP BY ym
        ORDER BY ym ASC
    `).all() as any[];
    const movementMap: Record<string, { inbound: number; outbound: number }> = {};
    movementRows.forEach(r => {
        movementMap[r.ym] = { inbound: Number(r.inbound || 0), outbound: Number(r.outbound || 0) };
    });
    const monthlyMovement: any[] = [];
    for (let i = 5; i >= 0; i--) {
        const d = new Date();
        d.setMonth(d.getMonth() - i);
        const ym = d.toISOString().slice(0, 7); // YYYY-MM
        const m = d.getMonth() + 1;
        const row = movementMap[ym] || { inbound: 0, outbound: 0 };
        monthlyMovement.push({ name: `${m}月`, in: row.inbound, out: row.outbound });
    }
    res.json({
        totalInventoryCount: totalInventoryCount.c,
        lowStockItems: lowStockItems.c,
        pendingReturns: pendingReturns.c,
        activeLoans: activeLoans.c,
        monthlyMovement
    });
});

// 9. REPAIRS
// 9. REPAIRS - 维修工单扩展 API
// Requirements: 5.1, 5.2, 5.4

// 获取所有维修工单
app.get('/api/repairs', (req, res) => {
    const { problem_category } = req.query;
    let sql = 'SELECT * FROM repair_tickets';
    const params: any[] = [];
    
    if (problem_category) {
        sql += ' WHERE problem_category = ?';
        params.push(problem_category);
    }
    
    sql += ' ORDER BY id DESC';
    
    const repairs = scopeFilter('REPAIR', db.prepare(sql).all(...params) as any[]).map((r: any) => ({
        ...r,
        custom_fields: JSON.parse(r.custom_fields || '{}')
    }));
    res.json(repairs);
});

// 获取单个维修工单详情
app.get('/api/repairs/:id', (req, res) => {
    const repair = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(req.params.id) as any;
    if (!repair) {
        return res.status(404).json({ error: '维修工单不存在' });
    }
    res.json({
        ...repair,
        custom_fields: JSON.parse(repair.custom_fields || '{}')
    });
});

// 创建维修工单（S4：编号缺省自动生成；客户与终端客户缺省取设备销售合同；手机、代录报修可暂不填问题分类，完成前必填）
app.post('/api/repairs', (req, res) => {
    try {
        res.json(repairService.create(req.body || {}));
    } catch (e: any) {
        if (e instanceof FlowError) return res.status(e.status).json({ error: e.message, details: e.details });
        console.error('创建维修工单失败', e);
        res.status(500).json({ error: '创建维修工单失败' });
    }
});

// 更新维修工单状态（S4：只允许 待处理→维修中→已完成、已完成→维修中（重新打开，需原因）；完成前问题分类与结果说明必填）
app.put('/api/repairs/:id/status', (req, res) => {
    const { status, technician, technician_id, reason } = req.body || {};
    const ticketId = parseInt(req.params.id);
    const ticket = repairService.get(ticketId);
    if (!ticket) return res.status(404).json({ error: '维修工单不存在' });
    if (!REPAIR_STATUS_NAMES.includes(status)) return res.status(400).json({ error: '维修状态值无效' });
    try {
        if (status === ticket.status_name) return res.json({ success: true });
        if (status === '维修中') {
            if (ticket.status_id === 'COMPLETED') repairService.reopen(ticketId, reason, { back_to_factory: req.body?.back_to_factory });
            else repairService.accept(ticketId, technician_id ? Number(technician_id) : technician);
        } else if (status === '已完成') {
            repairService.complete(ticketId, req.body || {});
        } else {
            return res.status(409).json({ error: '工单不能退回到待处理' });
        }
        res.json({ success: true });
    } catch (e: any) {
        if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
        console.error('更新维修状态失败', e);
        res.status(500).json({ error: '更新维修状态失败' });
    }
});

// 完整更新维修工单 - 支持故障原因、处理方案、配件、费用等字段
// Requirements: 5.2, 5.4
app.put('/api/repairs/:id', (req, res) => {
    const ticketId = parseInt(req.params.id);
    const data = req.body;
    
    // 获取旧数据用于日志记录
    const oldTicket = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticketId) as any;
    if (!oldTicket) {
        return res.status(404).json({ error: '维修工单不存在' });
    }
    
    // 验证问题分类必填 (Property 8)
    if (data.problem_category !== undefined && !data.problem_category) {
        return res.status(400).json({ error: '问题分类(problem_category)不能为空' });
    }
    
    // 验证问题分类值有效性
    if (data.problem_category) {
        const validCategories = ['HARDWARE', 'SOFTWARE', 'HUMAN_DAMAGE', 'OTHER'];
        if (!validCategories.includes(data.problem_category)) {
            return res.status(400).json({ error: '无效的问题分类值' });
        }
    }
    if (data.status_name !== undefined && !REPAIR_STATUS_NAMES.includes(data.status_name)) {
        return res.status(400).json({ error: '维修状态值无效' });
    }
    if (data.repair_cost !== undefined) {
        const repairCostViolations = validateOptionalNonNegativeAmount(data.repair_cost, {
            field: 'repair_cost',
            label: '维修费用',
        });
        if (repairCostViolations.length > 0) {
            return res.status(400).json({ error: repairCostViolations[0].message, details: repairCostViolations });
        }
    }
    
    // 构建更新语句
    const updates: string[] = [];
    const params: any[] = [];
    
    // 技术员绑定真实在职用户（同步更新 technician_id、technician、owner_id）
    if (data.technician_id !== undefined) {
        if (data.technician_id === null || data.technician_id === '') {
            updates.push('technician_id = ?', 'technician = ?');
            params.push(null, null);
        } else {
            const techUser = db.prepare("SELECT id, display_name FROM users WHERE id = ? AND status = 'ACTIVE'").get(Number(data.technician_id)) as { id: number; display_name: string } | undefined;
            if (!techUser) return res.status(400).json({ error: '技术员需为在职用户' });
            updates.push('technician_id = ?', 'technician = ?', 'owner_id = ?');
            params.push(techUser.id, techUser.display_name, techUser.id);
        }
    } else if (data.technician !== undefined) {
        if (isAuthOff()) {
            updates.push('technician = ?');
            params.push(data.technician);
        } else {
            const rawName = typeof data.technician === 'string' ? data.technician.trim() : '';
            if (!rawName) {
                updates.push('technician_id = ?', 'technician = ?');
                params.push(null, null);
            } else {
                const matched = db.prepare("SELECT id, display_name FROM users WHERE display_name = ? AND status = 'ACTIVE'").all(rawName) as Array<{ id: number; display_name: string }>;
                if (matched.length !== 1) return res.status(400).json({ error: '技术员请从在职用户中选择' });
                updates.push('technician_id = ?', 'technician = ?', 'owner_id = ?');
                params.push(matched[0].id, matched[0].display_name, matched[0].id);
            }
        }
    }

    // 可更新的字段列表
    const updatableFields = [
        'issue_description', 'problem_category', 
        'fault_reason', 'solution', 'parts_replaced', 'repair_cost', 'result_notes'
    ];
    
    updatableFields.forEach(field => {
        if (data[field] !== undefined) {
            updates.push(`${field} = ?`);
            params.push(data[field]);
        }
    });
    
    // 处理自定义字段
    if (data.custom_fields !== undefined) {
        updates.push('custom_fields = ?');
        params.push(JSON.stringify(data.custom_fields));
    }
    
    const statusChange = data.status_name !== undefined && data.status_name !== oldTicket.status_name;
    if (updates.length === 0 && !statusChange) {
        return res.status(400).json({ error: '没有要更新的字段' });
    }
    if (oldTicket.status_id === 'COMPLETED' && updates.length > 0 && !statusChange) {
        return res.status(409).json({ error: '工单已完成，如问题复现请重新打开' });
    }
    
    params.push(ticketId);
    
    if (updates.length > 0) db.prepare(`UPDATE repair_tickets SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    
    // 记录关键字段变更日志
    const keyFields = ['problem_category', 'fault_reason', 'solution', 'repair_cost'];
    keyFields.forEach(field => {
        if (data[field] !== undefined && oldTicket[field] !== data[field]) {
            const fieldLabels: Record<string, string> = {
                'problem_category': '问题分类',
                'fault_reason': '故障原因',
                'solution': '处理方案',
                'repair_cost': '维修费用'
            };
            createOperationLog(
                'REPAIR_TICKET',
                ticketId,
                'UPDATE',
                `${fieldLabels[field]}变更: ${oldTicket[field] || '(空)'} → ${data[field] || '(空)'}`,
                field,
                String(oldTicket[field] || ''),
                String(data[field] || '')
            );
        }
    });
    
    // 状态按维修流转规则变化（S4）：接单、完成（分类与结果必填）、重新打开（原因必填）
    if (statusChange) {
        try {
            if (data.status_name === '维修中') {
                if (oldTicket.status_id === 'COMPLETED') repairService.reopen(ticketId, data.reopen_reason ?? data.reason, { back_to_factory: data.back_to_factory });
                else repairService.accept(ticketId, data.technician_id ? Number(data.technician_id) : (isAuthOff() ? data.technician : null));
            } else if (data.status_name === '已完成') {
                repairService.complete(ticketId);
            } else {
                return res.status(409).json({ error: '工单不能退回到待处理' });
            }
        } catch (e: any) {
            if (e instanceof FlowError) return res.status(e.status).json({ error: e.message });
            throw e;
        }
    }
    
    // 返回更新后的工单
    const updatedTicket = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticketId) as any;
    res.json({
        ...updatedTicket,
        custom_fields: JSON.parse(updatedTicket.custom_fields || '{}')
    });
});

// 设备维修历史查询 API
// Requirements: 5.5 - 用户查看设备详情时显示该设备的完整维修历史记录
app.get('/api/devices/:sn/repairs', (req, res) => {
    const sn = req.params.sn;
    
    // 验证设备是否存在
    const device = db.prepare('SELECT id, serial_number, model_name FROM devices WHERE serial_number = ?').get(sn) as any;
    if (!device) {
        return res.status(404).json({ error: '设备不存在' });
    }
    
    // 获取该设备的所有维修记录，按创建时间倒序排列
    const repairs = db.prepare(`
        SELECT * FROM repair_tickets 
        WHERE device_sn = ? 
        ORDER BY created_at DESC, id DESC
    `).all(sn).map((r: any) => ({
        ...r,
        custom_fields: JSON.parse(r.custom_fields || '{}')
    }));
    
    res.json({
        device: {
            serial_number: device.serial_number,
            model_name: device.model_name
        },
        repairs: repairs,
        total: repairs.length
    });
});

// 9.5 CUSTOMER SALES CONTRACTS (用于退货关联)
// Requirements: 1.1, 1.2
// Property 1: 客户销售合同过滤正确性
// *For any* 客户ID和销售合同数据集，查询该客户的销售合同时，返回的所有合同的 customer_id 都应等于查询的客户ID
app.get('/api/customers/:id/sales-contracts', (req, res) => {
    const customerId = Number(req.params.id);
    if (!customerId || isNaN(customerId)) {
        return res.status(400).json({ error: '客户ID无效' });
    }
    
    // 验证客户存在且为客户类型
    const customer = getCustomerCompany(customerId);
    if (!customer) {
        return res.status(404).json({ error: '客户不存在' });
    }
    
    // 查询该客户的所有销售合同
    const contracts = db.prepare(`
        SELECT 
            id, contract_no, customer_id, terminal_customer_id, terminal_customer_name,
            sign_company_name, project_name, total_amount, signed_date,
            received_amount, warranty_start_date, warranty_end_date, created_by_id, owner_id
        FROM sales_contracts 
        WHERE customer_id = ? 
        ORDER BY id DESC
    `).all(customerId) as any[];
    
    res.json(scopeFilter('SALES_CONTRACT', contracts));
});

// 10. RETURNS
// 退货经库存账（backend/stock/returns.ts）：建单只登记 → 收货（退货入库进待检区）→ 按检验结果处理（合格入库 / 损坏报废）→ 换货发出
const returnStock = new ReturnStock({
    db,
    warehouse: () => warehouse,
    onWithdrawn: (serials, reason) => site.profiles.onWithdrawn(serials, reason),
    onShipped: (serials) => site.profiles.onShipped(serials),
});
// 列表带设备现状（状态、所在仓库）、目标仓库与报废单进度
const RETURN_LIST_SQL = `
    SELECT r.*, d.status_id AS device_status_id, d.status_name AS device_status_name,
        CASE WHEN d.status_id = 'STOCK' THEN w.name END AS device_warehouse_name,
        tw.name AS target_warehouse_name, s.scrap_no, s.status AS scrap_status
    FROM return_orders r
    LEFT JOIN devices d ON d.serial_number = r.device_sn
    LEFT JOIN warehouses w ON w.id = d.warehouse_id
    LEFT JOIN warehouses tw ON tw.id = r.target_warehouse_id
    LEFT JOIN scrap_orders s ON s.id = r.scrap_order_id
`;
// 支持按销售合同过滤：/api/returns?sales_contract_id=xxx
app.get('/api/returns', (req, res) => {
    const salesContractIdRaw = req.query.sales_contract_id;
    let rows: any[] = [];
    if (salesContractIdRaw !== undefined) {
        const salesContractId = Number(salesContractIdRaw);
        if (!Number.isInteger(salesContractId) || salesContractId <= 0) {
            return res.status(400).json({ error: 'sales_contract_id 无效' });
        }
        rows = db.prepare(`${RETURN_LIST_SQL} WHERE r.sales_contract_id = ? ORDER BY r.id DESC`).all(salesContractId) as any[];
    } else {
        rows = db.prepare(`${RETURN_LIST_SQL} ORDER BY r.id DESC`).all() as any[];
    }
    rows = scopeFilter('RETURN', rows);
    res.json(rows.map((r:any)=>({...r,custom_fields:JSON.parse(r.custom_fields||'{}')})));
});
const returnView = (id: number) => {
    const r = db.prepare(`${RETURN_LIST_SQL} WHERE r.id = ?`).get(id) as any;
    return r ? { ...r, custom_fields: JSON.parse(r.custom_fields || '{}') } : null;
};

// POST /api/returns - 创建退货单（扩展支持合同关联）
// Requirements: 1.3, 1.4, 2.1
// Property 3: 退货抵扣金额计算正确性
// Property 4: 退货单合同关联持久化
app.post('/api/returns', (req, res) => {
    const data = req.body;
    const requiredTextViolations = [
        ...validateRequiredText(data?.rma_no, { field: 'rma_no', label: 'RMA编号' }),
        ...validateRequiredText(data?.deviceSn, { field: 'deviceSn', label: '设备 SN' }),
        ...validateRequiredText(data?.reason, { field: 'reason', label: '退货原因' }),
    ];
    if (requiredTextViolations.length > 0) {
        return res.status(400).json({ error: requiredTextViolations[0].message, details: requiredTextViolations });
    }

    if (!data.customerId) return res.status(400).json({ error: '请选择客户' });
    if (!data.terminalCustomerId) return res.status(400).json({ error: '请选择终端客户' });
    if (!data.deviceSn || !String(data.deviceSn).trim()) return res.status(400).json({ error: '设备 SN 为必填项' });
    if (!['REFUND', 'REPLACEMENT'].includes(String(data.type || ''))) {
        return res.status(400).json({ error: '退货类型无效' });
    }

    const customerCompany = getCustomerCompany(Number(data.customerId));
    if (!customerCompany) return res.status(400).json({ error: '请选择有效客户' });

    const terminal = getTerminalCustomerOfCompany(Number(data.customerId), Number(data.terminalCustomerId));
    if (!terminal) return res.status(400).json({ error: '终端客户不属于该客户或不存在' });

    const device = db.prepare('SELECT serial_number, model_name, product_model_id, location, status_id, status_name FROM devices WHERE serial_number=?').get(data.deviceSn) as any;
    if (!device) return res.status(404).json({ error: '设备 SN 不存在' });
    // 建单只登记申请：设备须为已售出且没有未结束的退货单；设备状态、库存在收货时才变
    try {
        returnStock.checkCreate(device);
    } catch (e: any) {
        return sendStockError(res, e, '创建退货单失败');
    }
    
    // 处理销售合同关联 - Requirements: 1.3, 1.4, 2.1
    let salesContractId: number | null = null;
    let salesContractNo: string | null = null;
    let contractLineId: number | null = null;
    let returnQuantity: number | null = null;
    let unitPrice: number | null = null;
    let suggestedDeduction: number | null = null;
    
    if (data.sales_contract_id) {
        salesContractId = Number(data.sales_contract_id);
        
        // 验证销售合同存在且属于该客户
        const salesContract = db.prepare(`
            SELECT id, contract_no, customer_id 
            FROM sales_contracts 
            WHERE id = ?
        `).get(salesContractId) as any;
        
        if (!salesContract) {
            return res.status(404).json({ error: '销售合同不存在' });
        }
        
        if (salesContract.customer_id !== Number(data.customerId)) {
            return res.status(400).json({ error: '销售合同不属于该客户' });
        }
        
        salesContractNo = salesContract.contract_no;
        
        // 如果指定了合同明细行
        if (data.contract_line_id) {
            contractLineId = Number(data.contract_line_id);
            
            // 验证明细行存在且属于该合同
            const contractLine = db.prepare(`
                SELECT id, contract_id, unit_price, quantity, shipped_quantity
                FROM sales_contract_lines 
                WHERE id = ? AND contract_id = ?
            `).get(contractLineId, salesContractId) as any;
            
            if (!contractLine) {
                return res.status(404).json({ error: '合同明细行不存在或不属于该合同' });
            }
            
            unitPrice = contractLine.unit_price;
            
            // 设置退货数量（默认为1）
            returnQuantity = data.return_quantity ? Number(data.return_quantity) : 1;
            const quantityViolations = validateReturnQuantityAgainstShipped(returnQuantity, contractLine.shipped_quantity);
            if (quantityViolations.length > 0) {
                return res.status(400).json({ error: quantityViolations[0].message, details: quantityViolations });
            }
            
            // Property 3: 计算建议抵扣金额 = 单价 × 退货数量
            // Requirements: 1.3, 2.1
            suggestedDeduction = calculateSuggestedDeduction(unitPrice, returnQuantity);
        }
    }
    
    const info = db.prepare(`
        INSERT INTO return_orders (
            rma_no,
            customer_id,
            customer_name,
            terminal_customer_id,
            terminal_customer_name,
            device_sn,
            product_model_name,
            reason,
            type,
            status,
            created_at,
            custom_fields,
            sales_contract_id,
            sales_contract_no,
            contract_line_id,
            return_quantity,
            unit_price,
            suggested_deduction,
            created_by_id,
            owner_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        data.rma_no,
        Number(data.customerId),
        customerCompany.name,
        Number(data.terminalCustomerId),
        terminal.name,
        data.deviceSn,
        device?.model_name,
        data.reason,
        data.type,
        'PENDING',
        new Date().toISOString().split('T')[0],
        JSON.stringify(data.custom_fields || {}),
        salesContractId,
        salesContractNo,
        contractLineId,
        returnQuantity,
        unitPrice,
        suggestedDeduction,
        actorId(),
        actorId()
    );

    res.json({
        id: info.lastInsertRowid,
        suggested_deduction: suggestedDeduction
    });
});

// POST /api/returns/:id/receive - 退货收货：退货入库进待检区（经库存账），记下检验合格后放入的仓库
app.post('/api/returns/:id/receive', (req, res) => {
    try {
        const rma = returnStock.order(Number(req.params.id));
        const { device } = returnStock.checkReceive(rma);
        const target = returnStock.targetWarehouse(req.body?.warehouse_id, rma, device);
        db.transaction(() => { returnStock.receive(rma, target, { remarks: req.body?.remarks }); })();
        if (rma.sales_contract_id) flowEngine.recheckAuto('SALES', Number(rma.sales_contract_id));
        res.json(returnView(rma.id));
    } catch (e: any) {
        sendStockError(res, e, '退货收货失败');
    }
});

// POST /api/returns/:id/cancel - 取消退货申请（只限待收货的）
app.post('/api/returns/:id/cancel', (req, res) => {
    try {
        returnStock.cancel(Number(req.params.id), String(req.body?.reason ?? ''));
        res.json(returnView(Number(req.params.id)));
    } catch (e: any) {
        sendStockError(res, e, '取消退货单失败');
    }
});
// PUT /api/returns/:id/process - 按检验结果处理退货（扩展支持财务抵扣）
// 未收货的先收货（同一事务内写退货入库单）；合格 → 待检区移入目标仓库；损坏 → 移入不合格区并提交报废单（经报废确认环节）；
// 换货设备经库存账换货出库；退款抵扣照旧（负数收款 RETURN_DEDUCTION）
// Requirements: 2.2, 2.3, 2.4, 3.2, 3.3, 3.4, 3.5
// Property 5: 退货退款财务数据一致性
// Property 6: 换货设备型号一致性
// Property 7: 换货库存流水完整性
// Property 8: 换货设备状态一致性
// Property 9: 换货无财务记录
app.put('/api/returns/:id/process', (req, res) => {
    const id = Number(req.params.id);
    const { result, replacementDeviceSn, actual_deduction, deduction_reason, target_warehouse_id, inspection_note } = req.body || {};
    if (!id) return res.status(400).json({ error: '无效的退货单 ID' });
    if (!result) return res.status(400).json({ error: 'result 为必填项' });
    if (!['OK', 'DAMAGED'].includes(String(result))) {
        return res.status(400).json({ error: 'result 值无效' });
    }

    const rma = db.prepare('SELECT * FROM return_orders WHERE id=?').get(id) as any;
    if (!rma) return res.status(404).json({ error: '退货单不存在' });
    if (rma.status === 'COMPLETED') {
        return res.status(409).json({ error: '退货单已处理完成，不能重复处理' });
    }
    if (rma.status === 'CANCELLED') {
        return res.status(409).json({ error: '退货单已取消' });
    }
    if (rma.type === 'REPLACEMENT' && !String(replacementDeviceSn || '').trim()) {
        return res.status(400).json({ error: '换货类型必须提供换货设备序列号' });
    }

    const originalDev = db.prepare("SELECT * FROM devices WHERE serial_number=?").get(rma.device_sn) as any;
    if (!originalDev) return res.status(400).json({ error: '原设备序列号无效或不存在' });

    let replacementDev: any = null;
    if (replacementDeviceSn) {
        replacementDev = db.prepare("SELECT * FROM devices WHERE serial_number=?").get(replacementDeviceSn) as any;
        if (!replacementDev) return res.status(400).json({ error: '换货设备序列号无效或不存在' });
        if (replacementDev.serial_number === rma.device_sn) {
            return res.status(400).json({ error: '换货设备不能与原设备相同' });
        }
        if (replacementDev.status_id !== 'STOCK') {
            return res.status(409).json({ error: '换货设备必须处于在库状态' });
        }
        try {
            warehouse.ledger.assertUsable([replacementDev.serial_number], null);
        } catch (e: any) {
            return sendStockError(res, e, 'RMA 处理失败');
        }
        
        // Property 6: 换货设备型号一致性
        // Requirements: 3.2 - 验证换货设备与退回设备为同型号产品
        if (replacementDev.product_model_id !== originalDev.product_model_id) {
            return res.status(400).json({ error: '换货设备型号必须与退回设备一致' });
        }
    }

    // 处理财务抵扣金额
    let finalDeduction: number | null = null;
    if (rma.type === 'REFUND' && rma.sales_contract_id) {
        const salesContract = db.prepare('SELECT received_amount FROM sales_contracts WHERE id=?').get(rma.sales_contract_id) as any;
        if (!salesContract) {
            return res.status(404).json({ error: '销售合同不存在' });
        }
        const deductionViolations = validateOptionalNonNegativeAmount(actual_deduction, {
            field: 'actual_deduction',
            label: '实际抵扣金额',
        });
        if (deductionViolations.length > 0) {
            return res.status(400).json({ error: deductionViolations[0].message, details: deductionViolations });
        }
        // 退货退款类型：使用实际抵扣金额或建议抵扣金额
        finalDeduction = actual_deduction !== undefined && actual_deduction !== null 
            ? Number(actual_deduction) 
            : rma.suggested_deduction;
        if (Number(finalDeduction || 0) > Number(salesContract.received_amount || 0)) {
            return res.status(400).json({ error: '实际抵扣金额不能超过合同当前已收金额' });
        }
    }

    try {
        // 库存前置检查：未收货的按收货检查（已售出 / 旧数据退货待检）；已收货的设备须仍在库；合格放入的仓库须计入可用
        const { device } = returnStock.checkProcess(rma);
        const target = returnStock.targetWarehouse(target_warehouse_id, rma, device);
        let stock: { receive: { doc_no: string } | null; move: { doc_no: string } | null; scrap: { id: number; scrap_no: string; status: string } | null } = { receive: null, move: null, scrap: null };
        let replacementDoc: { doc_no: string } | null = null;

        db.transaction(() => {
            // 原设备：收货（如未收货）并按检验结果入库或报废（S6 撤出在收货时）
            stock = returnStock.process(rma, { result: result as 'OK' | 'DAMAGED', target, note: inspection_note });
            // 更新退货单状态和抵扣金额
            db.prepare(`
                UPDATE return_orders 
                SET status='COMPLETED', 
                    inspection_result=?, 
                    replacement_sn=?,
                    actual_deduction=?,
                    deduction_reason=?,
                    completed_at=?
                WHERE id=?
            `).run(result, replacementDeviceSn || null, finalDeduction, deduction_reason || null, new Date().toISOString(), id);

            // Property 5: 退货退款财务数据一致性
            // Requirements: 2.3, 2.4 - 退货退款类型的财务处理
            if (rma.type === 'REFUND' && finalDeduction && finalDeduction > 0 && rma.sales_contract_id) {
                // 负数收款记录；已收款与收款进度由记录累加重算（AGENTS：聚合值不直接改写）
                db.prepare(`
                    INSERT INTO receipt_records (
                        contract_id, amount, receipt_date, receipt_method, 
                        remarks, operator, operator_id, created_at, record_kind
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RETURN_DEDUCTION')
                `).run(
                    rma.sales_contract_id,
                    -finalDeduction,  // 负数金额
                    localDate(Date.now()),
                    '退货抵扣',
                    `退货单 ${rma.rma_no} 抵扣`,
                    actorName(),
                    actorId(),
                    new Date().toISOString()
                );
                syncSalesContractAggregates(rma.sales_contract_id);
            }

            // Property 7, 8: 换货设备经库存账换货出库为已售出，关联原销售合同与客户
            // Requirements: 3.3, 3.4 - 换货处理
            if (replacementDev) {
                replacementDoc = returnStock.shipReplacement(id, replacementDev.serial_number, { warranty_end_date: originalDev.warranty_end_date ?? null });
            }
            
            // Property 9: 换货无财务记录
            // Requirements: 3.5 - 换货不涉及金额变动，不创建财务记录
            // 注意：换货类型不会进入上面的财务处理分支，因为 rma.type !== 'REFUND'
        })();

        // 退款抵扣会减少已收款：重新判断收款类自动环节
        if (rma.sales_contract_id) flowEngine.recheckAuto('SALES', Number(rma.sales_contract_id));
        res.json({ 
            success: true,
            actual_deduction: finalDeduction,
            receive_doc_no: stock.receive?.doc_no ?? rma.receive_doc_no ?? null,
            process_doc_no: stock.move?.doc_no ?? null,
            scrap: stock.scrap,
            replacement_doc_no: (replacementDoc as { doc_no: string } | null)?.doc_no ?? null,
            return_order: returnView(id),
        });
    } catch (e: any) {
        sendStockError(res, e, 'RMA 处理失败');
    }
});

// 11. LOANS
app.get('/api/loans', (req, res) => res.json(scopeFilter('LOAN', db.prepare('SELECT * FROM loan_orders ORDER BY id DESC').all() as any[]).map((r:any)=>({...r, device_sn_list: JSON.parse(r.device_sn_list||'[]'), custom_fields:JSON.parse(r.custom_fields||'{}')}))));

/**
 * 创建借出单 API
 * Requirements: 5.1, 5.2, 5.3, 5.4
 * Property 11: 借出单必须关联生效合同
 * Property 13: 借出单客户信息继承
 * Property 14: 借出设备状态验证
 */
app.post('/api/loans', (req, res) => {
    const data = req.body || {};
    const loanContractId = Number(data.loan_contract_id);
    const durationDays = Number(data.durationDays);
    const deviceIdsRaw = data.deviceIds;

    // 验证出借合同ID - Requirements: 5.1
    if (!Number.isInteger(loanContractId) || loanContractId <= 0) {
        return res.status(400).json({ error: '必须选择一个出借合同 (loan_contract_id 无效)' });
    }

    // 查询出借合同 - Requirements: 5.1
    const loanContract = db.prepare(
        'SELECT * FROM loan_contracts WHERE id = ?'
    ).get(loanContractId) as any;

    if (!loanContract) {
        return res.status(404).json({ error: '出借合同不存在' });
    }

    // 验证出借合同状态为 ACTIVE - Requirements: 5.1, Property 11
    if (loanContract.status !== 'ACTIVE') {
        return res.status(400).json({ error: '出借合同未生效，无法创建借出单' });
    }

    // 从出借合同继承客户和终端客户信息 - Requirements: 5.2, Property 13
    const borrowerId = loanContract.customer_id;
    const borrowerName = loanContract.customer_name;
    const terminalCustomerId = loanContract.terminal_customer_id;
    const terminalCustomerName = loanContract.terminal_customer_name;
    const loanContractNo = loanContract.contract_no;

    if (!Array.isArray(deviceIdsRaw) || deviceIdsRaw.length === 0) {
        return res.status(400).json({ error: 'deviceIds 必须为非空数组' });
    }
    const deviceIds = deviceIdsRaw.map((v: any) => Number(v));
    if (deviceIds.some(id => !Number.isInteger(id) || id <= 0)) {
        return res.status(400).json({ error: 'deviceIds 必须为数字数组' });
    }
    if (!Number.isFinite(durationDays) || durationDays <= 0) {
        return res.status(400).json({ error: 'durationDays 必须大于 0' });
    }

    const placeholders = deviceIds.map(() => '?').join(',');
    const devices = db.prepare(`SELECT * FROM devices WHERE id IN (${placeholders})`).all(...deviceIds) as any[];
    if (devices.length !== deviceIds.length) {
        return res.status(400).json({ error: '部分设备不存在' });
    }
    
    // 验证设备状态为 STOCK - Requirements: 5.3, Property 14
    const notStock = devices.filter(d => d.status_id !== 'STOCK');
    if (notStock.length > 0) {
        return res.status(409).json({ error: '所选设备必须全部处于在库(STOCK)状态' });
    }
    // S5：所在仓库计入可用、未被合同预留
    try {
        warehouse.ledger.assertUsable(devices.map((d) => d.serial_number), null);
    } catch (e: any) {
        return sendStockError(res, e, '创建借出单失败');
    }

    const modelNames = [...new Set(devices.map(d => d.model_name))].join(', ');
    const snList = devices.map(d => d.serial_number);
    const start = new Date().toISOString().split('T')[0];
    const due = new Date(Date.now() + durationDays * 86400000).toISOString().split('T')[0];

    const tx = db.transaction(() => {
        // 插入借出单，包含出借合同关联 - Requirements: 5.4
        const info = db.prepare(`
            INSERT INTO loan_orders (
                loan_no,
                borrower_id,
                borrower_name,
                terminal_customer_id,
                terminal_customer_name,
                start_date,
                due_date,
                status,
                device_sn_list,
                device_model_names,
                purpose,
                custom_fields,
                loan_contract_id,
                loan_contract_no,
                created_by_id,
                owner_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            data.loan_no,
            borrowerId,
            borrowerName,
            terminalCustomerId,
            terminalCustomerName,
            start,
            due,
            'ACTIVE',
            JSON.stringify(snList),
            modelNames,
            data.purpose || null,
            JSON.stringify(data.custom_fields || {}),
            loanContractId,
            loanContractNo,
            actorId(),
            actorId()
        );

        // 借出出库（S5 经库存账）：按产品、所在位置分组
        const groups = new Map<string, { product_id: number; warehouse_id: number; bin_id: number; sns: string[] }>();
        devices.forEach((d) => {
            const key = `${d.product_model_id}:${d.warehouse_id}:${d.bin_id ?? 0}`;
            if (!groups.has(key)) groups.set(key, { product_id: d.product_model_id, warehouse_id: d.warehouse_id, bin_id: d.bin_id ?? 0, sns: [] });
            groups.get(key)!.sns.push(d.serial_number);
        });
        warehouse.ledger.postStockDocument({
            prefix: 'LO', business_type: 'LOAN_OUT', direction: 'OUT', company_id: borrowerId, company_name: borrowerName,
            terminal_customer_id: terminalCustomerId, terminal_customer_name: terminalCustomerName, ref_type: 'LOAN', ref_id: Number(info.lastInsertRowid),
            remarks: `借出单 ${data.loan_no ?? ''}`.trim(),
            lines: Array.from(groups.values()).map((g) => ({ product_id: g.product_id, serial_numbers: g.sns, from: { warehouse_id: g.warehouse_id, bin_id: g.bin_id }, to: null, out_status: 'LOAN' })),
        });
        db.prepare(`UPDATE devices SET current_company_name=? WHERE id IN (${placeholders})`).run(borrowerName, ...deviceIds);

        return info.lastInsertRowid;
    });

    try {
        const newId = tx();
        res.json({ id: newId });
    } catch (e: any) {
        sendStockError(res, e, '创建借出单失败');
    }
});
app.put('/api/loans/:id/close', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: '借出单ID无效' });
    }
    const loan = db.prepare('SELECT * FROM loan_orders WHERE id=?').get(id) as any;
    if (!loan) {
        return res.status(404).json({ error: '借出单不存在' });
    }
    if (loan.status !== 'ACTIVE') {
        return res.status(400).json({ error: '仅借出中的单据允许归还入库' });
    }

    const sns: string[] = JSON.parse(loan.device_sn_list);
    try {
        db.transaction(() => {
            db.prepare("UPDATE loan_orders SET status='RETURNED', return_date=? WHERE id=?").run(new Date().toISOString().split('T')[0], id);
            // S6：投放收回的设备撤出现场运维
            site.profiles.onWithdrawn(sns, `借出单 ${loan.loan_no ?? loan.id} 归还`);
            // 归还入库（S5 经库存账）：回到借出前所在的仓库；仍在借出中的才入库
            const back = sns.map((sn) => db.prepare('SELECT * FROM devices WHERE serial_number = ?').get(sn) as any).filter((d) => d && d.status_id === 'LOAN');
            const groups = new Map<string, { product_id: number; warehouse_id: number; bin_id: number; sns: string[] }>();
            const fallback = warehouse.ledger.defaultWarehouse().id;
            back.forEach((d) => {
                const wh = warehouse.ledger.warehouse(d.warehouse_id)?.status === 'ACTIVE' ? d.warehouse_id : fallback;
                const key = `${d.product_model_id}:${wh}:${wh === d.warehouse_id ? d.bin_id ?? 0 : 0}`;
                if (!groups.has(key)) groups.set(key, { product_id: d.product_model_id, warehouse_id: wh, bin_id: wh === d.warehouse_id ? d.bin_id ?? 0 : 0, sns: [] });
                groups.get(key)!.sns.push(d.serial_number);
            });
            if (groups.size > 0) {
                warehouse.ledger.postStockDocument({
                    prefix: 'LR', business_type: 'LOAN_RETURN', direction: 'IN', company_id: loan.borrower_id || null, company_name: loan.borrower_name || null,
                    terminal_customer_id: loan.terminal_customer_id || null, terminal_customer_name: loan.terminal_customer_name || null, ref_type: 'LOAN', ref_id: id,
                    remarks: `借出单 ${loan.loan_no ?? ''} 归还`.trim(),
                    lines: Array.from(groups.values()).map((g) => ({ product_id: g.product_id, serial_numbers: g.sns, from: null, to: { warehouse_id: g.warehouse_id, bin_id: g.bin_id } })),
                });
            }
            const clear = db.prepare('UPDATE devices SET current_company_name = NULL WHERE serial_number = ?');
            back.forEach((d) => clear.run(d.serial_number));
        })();
    } catch (e: any) {
        return sendStockError(res, e, '归还入库失败');
    }
    res.json({success:true});
});

// ============================================
// 12. LOAN CONTRACTS (出借合同)
// Requirements: 4.1, 4.2, 4.3, 4.4, 4.5
// ============================================

/**
 * 生成出借合同编号
 * Property 10: 出借合同编号格式正确性
 * 格式：LC-YYYYMMDD-XXX
 */
const generateLoanContractNo = (): string => {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    const dateStr = `${year}${month}${day}`;
    
    // 查询当天已有的合同数量
    const count = db.prepare(
        "SELECT COUNT(*) as c FROM loan_contracts WHERE contract_no LIKE ?"
    ).get(`LC-${dateStr}-%`) as { c: number };
    
    const seq = String((count?.c || 0) + 1).padStart(3, '0');
    return `LC-${dateStr}-${seq}`;
};

/**
 * 计算押金状态
 * Property 15: 押金状态计算正确性
 */
const calculateDepositStatusFromRecords = (
    depositAmount: number,
    contractId: number
): string => {
    if (depositAmount <= 0) {
        return 'NONE';
    }
    
    const records = db.prepare(
        "SELECT type FROM deposit_records WHERE loan_contract_id = ?"
    ).all(contractId) as { type: string }[];
    
    const hasReturn = records.some(r => r.type === 'RETURN');
    if (hasReturn) {
        return 'RETURNED';
    }
    
    const hasReceive = records.some(r => r.type === 'RECEIVE');
    if (hasReceive) {
        return 'RECEIVED';
    }
    
    return 'PENDING';
};

// GET /api/loan-contracts - 获取出借合同列表
// Requirements: 4.1
app.get('/api/loan-contracts', (req, res) => {
    try {
        const contracts = db.prepare(`
            SELECT 
                lc.*,
                (SELECT COUNT(*) FROM loan_orders lo 
                 WHERE lo.loan_contract_id = lc.id AND lo.status = 'ACTIVE') as active_loan_count
            FROM loan_contracts lc
            ORDER BY lc.id DESC
        `).all() as any[];
        
        const result = scopeFilter('LOAN_CONTRACT', contracts).map(c => ({
            ...c,
            custom_fields: JSON.parse(c.custom_fields || '{}')
        }));
        
        res.json(result);
    } catch (e: any) {
        console.error('获取出借合同列表失败', e);
        res.status(500).json({ error: '获取出借合同列表失败' });
    }
});

// POST /api/loan-contracts - 创建出借合同
// Requirements: 4.2, 4.3
app.post('/api/loan-contracts', (req, res) => {
    try {
        const data = req.body || {};
        const customerId = Number(data.customer_id);
        const terminalCustomerId = Number(data.terminal_customer_id);
        
        // 验证客户
        if (!Number.isInteger(customerId) || customerId <= 0) {
            return res.status(400).json({ error: 'customer_id 无效' });
        }
        
        const customer = getCustomerCompany(customerId);
        if (!customer) {
            return res.status(404).json({ error: '客户不存在' });
        }
        
        // 验证终端客户
        if (!Number.isInteger(terminalCustomerId) || terminalCustomerId <= 0) {
            return res.status(400).json({ error: 'terminal_customer_id 无效' });
        }
        
        const terminal = getTerminalCustomerOfCompany(customerId, terminalCustomerId);
        if (!terminal) {
            return res.status(404).json({ error: '终端客户不存在或不属于该客户' });
        }
        
        // 验证日期
        if (!data.start_date || !data.end_date) {
            return res.status(400).json({ error: '开始日期和结束日期为必填项' });
        }
        
        const dateViolations = validateLoanContractDates(data);
        if (dateViolations.length > 0) {
            return res.status(400).json({ error: dateViolations[0].message, details: dateViolations });
        }
        
        // 验证押金金额
        const depositAmount = Number(data.deposit_amount) || 0;
        const depositViolations = validateOptionalNonNegativeAmount(depositAmount, {
            field: 'deposit_amount',
            label: '押金金额',
        });
        if (depositViolations.length > 0) {
            return res.status(400).json({ error: depositViolations[0].message, details: depositViolations });
        }
        
        // 生成合同编号
        const contractNo = generateLoanContractNo();
        
        // 计算初始押金状态
        const depositStatus = depositAmount > 0 ? 'PENDING' : 'NONE';
        
        const info = db.prepare(`
            INSERT INTO loan_contracts (
                contract_no,
                customer_id,
                customer_name,
                terminal_customer_id,
                terminal_customer_name,
                start_date,
                end_date,
                deposit_amount,
                deposit_status,
                status,
                terms,
                remarks,
                created_at,
                custom_fields,
                created_by_id,
                owner_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            contractNo,
            customerId,
            customer.name,
            terminalCustomerId,
            terminal.name,
            data.start_date,
            data.end_date,
            depositAmount,
            depositStatus,
            'DRAFT',
            data.terms || null,
            data.remarks || null,
            new Date().toISOString(),
            JSON.stringify(data.custom_fields || {}),
            actorId(),
            actorId()
        );
        
        res.json({ id: info.lastInsertRowid, contract_no: contractNo });
    } catch (e: any) {
        console.error('创建出借合同失败', e);
        res.status(500).json({ error: '创建出借合同失败' });
    }
});

// GET /api/loan-contracts/:id - 获取出借合同详情（含关联借出单）
// Requirements: 4.1, 5.5
app.get('/api/loan-contracts/:id', (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'id 无效' });
        }
        
        const contract = db.prepare(`
            SELECT * FROM loan_contracts WHERE id = ?
        `).get(id) as any;
        
        if (!contract) {
            return res.status(404).json({ error: '出借合同不存在' });
        }
        
        // 获取关联的借出单
        const loanOrders = db.prepare(`
            SELECT * FROM loan_orders WHERE loan_contract_id = ? ORDER BY id DESC
        `).all(id) as any[];
        
        const result = {
            ...contract,
            custom_fields: JSON.parse(contract.custom_fields || '{}'),
            loan_orders: loanOrders.map((lo: any) => ({
                ...lo,
                device_sn_list: JSON.parse(lo.device_sn_list || '[]'),
                custom_fields: JSON.parse(lo.custom_fields || '{}')
            })),
            active_loan_count: loanOrders.filter((lo: any) => lo.status === 'ACTIVE').length
        };
        
        res.json(result);
    } catch (e: any) {
        console.error('获取出借合同详情失败', e);
        res.status(500).json({ error: '获取出借合同详情失败' });
    }
});

// PUT /api/loan-contracts/:id/status - 更新出借合同状态
// Requirements: 4.4, 4.5
// Property 12: 合同结束条件验证
app.put('/api/loan-contracts/:id/status', (req, res) => {
    try {
        const id = Number(req.params.id);
        const { status } = req.body || {};
        
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'id 无效' });
        }
        
        const validStatuses = ['DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: '无效的状态值' });
        }
        
        const contract = db.prepare('SELECT * FROM loan_contracts WHERE id = ?').get(id) as any;
        if (!contract) {
            return res.status(404).json({ error: '出借合同不存在' });
        }
        
        // 状态转换验证
        const currentStatus = contract.status;
        
        // DRAFT -> ACTIVE: 允许
        // ACTIVE -> COMPLETED: 需要验证所有借出单已归还
        // ACTIVE -> CANCELLED: 需要验证没有活跃借出单
        // COMPLETED/CANCELLED -> 其他: 不允许
        
        if (currentStatus === 'COMPLETED' || currentStatus === 'CANCELLED') {
            return res.status(400).json({ error: '已结束或已取消的合同不能变更状态' });
        }
        
        if (status === 'COMPLETED') {
            // Property 12: 合同结束条件验证
            // 检查是否有未归还的借出单
            const activeLoanCount = db.prepare(
                "SELECT COUNT(*) as c FROM loan_orders WHERE loan_contract_id = ? AND status != 'RETURNED'"
            ).get(id) as { c: number };
            
            if (activeLoanCount.c > 0) {
                return res.status(400).json({ 
                    error: '存在未归还的借出单，无法结束合同',
                    active_loan_count: activeLoanCount.c
                });
            }
        }
        
        if (status === 'CANCELLED') {
            // 检查是否有活跃借出单
            const activeLoanCount = db.prepare(
                "SELECT COUNT(*) as c FROM loan_orders WHERE loan_contract_id = ? AND status = 'ACTIVE'"
            ).get(id) as { c: number };
            
            if (activeLoanCount.c > 0) {
                return res.status(400).json({ 
                    error: '存在借出中的设备，无法取消合同',
                    active_loan_count: activeLoanCount.c
                });
            }
        }
        
        db.prepare('UPDATE loan_contracts SET status = ? WHERE id = ?').run(status, id);
        
        res.json({ success: true });
    } catch (e: any) {
        console.error('更新出借合同状态失败', e);
        res.status(500).json({ error: '更新出借合同状态失败' });
    }
});

// ============================================
// 13. DEPOSIT MANAGEMENT (押金管理)
// Requirements: 6.1, 6.2, 6.3, 6.5
// ============================================

// POST /api/loan-contracts/:id/deposit - 记录押金收取/退还
// Requirements: 6.2, 6.3, 6.5
// Property 15: 押金状态计算正确性
app.post('/api/loan-contracts/:id/deposit', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        const data = req.body || {};
        
        if (!Number.isInteger(contractId) || contractId <= 0) {
            return res.status(400).json({ error: 'id 无效' });
        }
        
        // 验证合同存在
        const contract = db.prepare('SELECT * FROM loan_contracts WHERE id = ?').get(contractId) as any;
        if (!contract) {
            return res.status(404).json({ error: '出借合同不存在' });
        }
        
        // 验证押金类型
        const validTypes = ['RECEIVE', 'RETURN'];
        if (!validTypes.includes(data.type)) {
            return res.status(400).json({ error: '无效的押金类型，必须为 RECEIVE 或 RETURN' });
        }
        
        // 验证金额
        const amount = Number(data.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({ error: '押金金额必须大于0' });
        }
        
        // 验证支付方式
        if (!data.payment_method) {
            return res.status(400).json({ error: '支付方式为必填项' });
        }
        
        // 业务规则验证
        const existingRecords = db.prepare(
            'SELECT type FROM deposit_records WHERE loan_contract_id = ?'
        ).all(contractId) as { type: string }[];
        
        const hasReceive = existingRecords.some(r => r.type === 'RECEIVE');
        const hasReturn = existingRecords.some(r => r.type === 'RETURN');
        
        if (data.type === 'RECEIVE') {
            // 如果已经收取过押金，不能再次收取
            if (hasReceive) {
                return res.status(400).json({ error: '押金已收取，不能重复收取' });
            }
            // 如果合同没有设置押金，不能收取
            if (contract.deposit_amount <= 0) {
                return res.status(400).json({ error: '该合同为免押金合同，无需收取押金' });
            }
        }
        
        if (data.type === 'RETURN') {
            // 如果没有收取过押金，不能退还
            if (!hasReceive) {
                return res.status(400).json({ error: '尚未收取押金，无法退还' });
            }
            // 如果已经退还过押金，不能再次退还
            if (hasReturn) {
                return res.status(400).json({ error: '押金已退还，不能重复退还' });
            }
        }
        const exactAmountViolations = validateExactAmount(amount, contract.deposit_amount, {
            field: 'amount',
            label: '押金金额',
            expectedLabel: '合同约定押金金额',
        });
        if (exactAmountViolations.length > 0) {
            return res.status(400).json({ error: exactAmountViolations[0].message, details: exactAmountViolations });
        }
        
        const recordDate = data.record_date || new Date().toISOString().split('T')[0];
        
        const tx = db.transaction(() => {
            // 插入押金记录
            const info = db.prepare(`
                INSERT INTO deposit_records (
                    loan_contract_id,
                    type,
                    amount,
                    record_date,
                    payment_method,
                    remarks,
                    operator,
                    operator_id,
                    created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                contractId,
                data.type,
                amount,
                recordDate,
                data.payment_method,
                data.remarks || null,
                actorName(),
                actorId(),
                new Date().toISOString()
            );
            
            // 更新合同押金状态
            // Property 15: 押金状态计算正确性
            const newDepositStatus = calculateDepositStatusFromRecords(contract.deposit_amount, contractId);
            db.prepare('UPDATE loan_contracts SET deposit_status = ? WHERE id = ?').run(newDepositStatus, contractId);
            
            return info.lastInsertRowid;
        });
        
        const newId = tx();
        
        // 获取更新后的合同信息
        const updatedContract = db.prepare('SELECT deposit_status FROM loan_contracts WHERE id = ?').get(contractId) as any;
        
        res.json({ 
            id: newId, 
            deposit_status: updatedContract.deposit_status 
        });
    } catch (e: any) {
        console.error('记录押金失败', e);
        res.status(500).json({ error: '记录押金失败' });
    }
});

// GET /api/loan-contracts/:id/deposits - 获取押金记录
// Requirements: 6.1
app.get('/api/loan-contracts/:id/deposits', (req, res) => {
    try {
        const contractId = Number(req.params.id);
        
        if (!Number.isInteger(contractId) || contractId <= 0) {
            return res.status(400).json({ error: 'id 无效' });
        }
        
        // 验证合同存在
        const contract = db.prepare('SELECT id, deposit_amount, deposit_status FROM loan_contracts WHERE id = ?').get(contractId) as any;
        if (!contract) {
            return res.status(404).json({ error: '出借合同不存在' });
        }
        
        // 获取押金记录
        const records = db.prepare(`
            SELECT * FROM deposit_records 
            WHERE loan_contract_id = ? 
            ORDER BY created_at DESC
        `).all(contractId);
        
        res.json({
            deposit_amount: contract.deposit_amount,
            deposit_status: contract.deposit_status,
            records
        });
    } catch (e: any) {
        console.error('获取押金记录失败', e);
        res.status(500).json({ error: '获取押金记录失败' });
    }
});

// Enums & Custom Fields & OneTime (Unchanged)
app.get('/api/enums', (req, res) => {
    const types = db.prepare('SELECT * FROM enum_types').all() as any[];
    const items = db.prepare('SELECT * FROM enum_items').all() as any[];
    res.json(types.map(t => ({
        code: t.code, name: t.name,
        items: items.filter(i => i.type_code === t.code).map(({id, label, color}) => ({id, label, color}))
    })));
});
app.post('/api/enums', (req, res) => {
    const body = req.body || {};
    const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
    const violations = validateEnumTypePayload(body, { allowAutoCode: true });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    const name = String(body.name).trim();
    if (rawCode) {
        const existing = db.prepare('SELECT code FROM enum_types WHERE code = ?').get(rawCode) as any;
        if (existing) {
            return res.status(409).json({ error: '字典类型编码已存在' });
        }
    }

    const code = db.transaction(() => {
        const assigned = rawCode || allocateCode(db, 'ENUM_TYPE');
        if (rawCode) registerCode(db, assigned, 'ENUM_TYPE');
        db.prepare('INSERT INTO enum_types (code, name) VALUES (?, ?)').run(assigned, name);
        return assigned;
    })();
    res.json({ success: true, code });
});
// 更新字典类型（仅允许改 name）
app.put('/api/enums/:code', (req, res) => {
    const code = req.params.code;
    const violations = validateEnumTypePayload({ code, name: req.body?.name });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }
    const info = db.prepare('UPDATE enum_types SET name=? WHERE code=?').run(String(req.body.name).trim(), code);
    if (info.changes === 0) return res.status(404).json({ error: '字典类型不存在' });
    res.json({ success: true });
});
app.delete('/api/enums/:code', (req, res) => { db.prepare('DELETE FROM enum_types WHERE code=?').run(req.params.code); res.json({success: true}); });
app.post('/api/enums/:code/items', (req, res) => {
    const typeCode = req.params.code;
    const type = db.prepare('SELECT code FROM enum_types WHERE code = ?').get(typeCode) as any;
    if (!type) {
        return res.status(404).json({ error: '字典类型不存在' });
    }

    const rawId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const violations = validateEnumItemPayload(req.body || {}, { allowAutoCode: true });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    if (rawId) {
        const exists = db
            .prepare('SELECT id FROM enum_items WHERE type_code = ? AND id = ?')
            .get(typeCode, rawId) as any;
        if (exists) {
            return res.status(409).json({ error: '同一字典下的枚举项编码不能重复' });
        }
    }

    const itemId = db.transaction(() => {
        const assigned = rawId || allocateCode(db, 'ENUM_ITEM');
        if (rawId) registerCode(db, assigned, 'ENUM_ITEM');
        db.prepare('INSERT INTO enum_items (type_code, id, label, color) VALUES (?, ?, ?, ?)')
            .run(typeCode, assigned, String(req.body.label).trim(), req.body.color || null);
        return assigned;
    })();
    res.json({ success: true, id: itemId });
});
// 更新枚举值（允许改 label/color；如传入新 id 且不同则尝试改主键）
app.put('/api/enums/:code/items/:id', (req, res) => {
    const typeCode = req.params.code;
    const oldId = req.params.id;
    const { id: newId, label, color } = req.body || {};
    const type = db.prepare('SELECT code FROM enum_types WHERE code = ?').get(typeCode) as any;
    if (!type) {
        return res.status(404).json({ error: '字典类型不存在' });
    }

    const violations = validateEnumItemPayload({
        id: newId || oldId,
        label,
    });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    const tx = db.transaction(() => {
        if (newId && newId !== oldId) {
            const exists = db.prepare('SELECT 1 FROM enum_items WHERE type_code=? AND id=?').get(typeCode, newId);
            if (exists) {
                const err: any = new Error('枚举值已存在');
                err.status = 409;
                throw err;
            }
            const info = db.prepare('UPDATE enum_items SET id=?, label=?, color=? WHERE type_code=? AND id=?')
                .run(String(newId).trim(), String(label).trim(), color || null, typeCode, oldId);
            if (info.changes === 0) {
                const err: any = new Error('枚举值不存在');
                err.status = 404;
                throw err;
            }
        } else {
            const info = db.prepare('UPDATE enum_items SET label=?, color=? WHERE type_code=? AND id=?')
                .run(String(label).trim(), color || null, typeCode, oldId);
            if (info.changes === 0) {
                const err: any = new Error('枚举值不存在');
                err.status = 404;
                throw err;
            }
        }
    });

    try {
        tx();
        res.json({ success: true });
    } catch (e: any) {
        if (e?.status) return res.status(e.status).json({ error: e.message });
        console.error('更新枚举值失败', e);
        res.status(500).json({ error: '更新枚举值失败' });
    }
});
app.delete('/api/enums/:code/items/:id', (req, res) => { db.prepare('DELETE FROM enum_items WHERE type_code=? AND id=?').run(req.params.code, req.params.id); res.json({success: true}); });
// ============================================
// CUSTOM FIELDS API (自定义字段)
// Requirements: 1.1, 1.2, 1.3, 3.1, 4.1, 5.1, 6.1
// ============================================

// GET /api/custom-fields - 获取自定义字段定义（支持新字段）
// Requirements: 1.1, 3.1 - 支持 display_locations、value_source、condition_rules、formula、default_value
app.get('/api/custom-fields', (req, res) => {
    const baseSql = `
        SELECT id, entity_type, key, label, field_type, options_code, required,
               show_in_list, display_order, sortable, filterable,
               condition_field, condition_value, column_width,
               display_locations, value_source, condition_rules, formula, default_value
        FROM custom_field_definitions
    `;
    const type = req.query.type ? String(req.query.type) : null;
    const rows = type
        ? db.prepare(`${baseSql} WHERE entity_type = ?`).all(type)
        : db.prepare(baseSql).all();
    // 转换 SQLite 整数为布尔值，解析 JSON 字段
    const result = rows.map((row: any) => ({
        ...row,
        required: !!row.required,
        show_in_list: !!row.show_in_list,
        sortable: !!row.sortable,
        filterable: !!row.filterable,
        // 解析 JSON 字段
        display_locations: row.display_locations ? JSON.parse(row.display_locations) : [],
        value_source: row.value_source || 'INPUT',
        condition_rules: row.condition_rules ? JSON.parse(row.condition_rules) : [],
        formula: row.formula || null,
        default_value: row.default_value || null
    }));
    res.json(result);
});

// GET /api/custom-fields/list-columns - 获取列表显示字段
// Requirements: 1.2, 2.1, 2.2
// Property 1: 列表显示字段过滤 - 返回 display_locations 包含 'LIST' 或 show_in_list=true 的字段
// Property 2: 字段显示顺序一致性 - 按 display_order 升序排序
app.get('/api/custom-fields/list-columns', (req, res) => {
    const entityType = req.query.type;
    if (!entityType) {
        return res.status(400).json({ error: 'type parameter is required' });
    }
    // 获取所有该实体类型的字段，然后在应用层过滤
    // 因为 display_locations 是 JSON 字段，SQLite 的 JSON 查询能力有限
    const rows = db.prepare(`
        SELECT id, entity_type, key, label, field_type, options_code,
               show_in_list, display_order, sortable, filterable,
               condition_field, condition_value, column_width,
               display_locations, value_source, condition_rules, formula, default_value
        FROM custom_field_definitions 
        WHERE entity_type = ?
        ORDER BY display_order ASC
    `).all(entityType);
    
    // 转换并过滤：根据 display_locations 或 show_in_list 判断是否在列表显示
    const result = rows
        .map((row: any) => {
            const displayLocations = row.display_locations ? JSON.parse(row.display_locations) : [];
            return {
                ...row,
                show_in_list: !!row.show_in_list,
                sortable: !!row.sortable,
                filterable: !!row.filterable,
                // 解析 JSON 字段
                display_locations: displayLocations,
                value_source: row.value_source || 'INPUT',
                condition_rules: row.condition_rules ? JSON.parse(row.condition_rules) : [],
                formula: row.formula || null,
                default_value: row.default_value || null
            };
        })
        .filter((field: any) => {
            // 优先使用 display_locations 判断
            if (field.display_locations && field.display_locations.length > 0) {
                return field.display_locations.includes('LIST');
            }
            // 兼容旧的 show_in_list 配置
            return field.show_in_list === true;
        });
    
    res.json(result);
});

// POST /api/custom-fields - 创建自定义字段（支持新字段）
// Requirements: 1.1, 1.3, 3.1, 4.1, 5.1, 6.1
app.post('/api/custom-fields', (req, res) => {
    const body = req.body || {};
    const entityType = String(body.entity_type || '').trim();
    const rawKey = typeof body.key === 'string' ? body.key.trim() : '';
    const normalizedValueSource = typeof body.value_source === 'string' && body.value_source.trim()
        ? String(body.value_source).trim()
        : 'INPUT';
    const mergedData = {
        ...body,
        entity_type: entityType,
        key: rawKey,
        display_locations: body.display_locations,
        value_source: normalizedValueSource,
        condition_rules: body.condition_rules,
        formula: body.formula,
    };

    const violations = validateCustomFieldPayload(mergedData, {
        availableEnumCodes: getEnumCodes(),
        knownFieldTypes: buildCustomFieldTypeMap(entityType),
        allowAutoKey: true,
    });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    if (rawKey) {
        const duplicate = db
            .prepare('SELECT id FROM custom_field_definitions WHERE entity_type = ? AND key = ?')
            .get(entityType, rawKey) as any;
        if (duplicate) {
            return res.status(409).json({ error: '同一实体下字段 Key 不能重复' });
        }
    }

    const normalizedDisplayLocations = normalizeDisplayLocations(body.display_locations);
    const normalizedConditionRules = normalizedValueSource === 'CONDITION'
        ? normalizeConditionRules(body.condition_rules)
        : [];
    const normalizedFormula = normalizedValueSource === 'FORMULA'
        ? String(body.formula || '').trim()
        : null;

    const created = db.transaction(() => {
        const key = rawKey || allocateCode(db, 'CUSTOM_FIELD', entityType);
        if (rawKey) registerCode(db, key, 'CUSTOM_FIELD');
        const info = db.prepare(`
            INSERT INTO custom_field_definitions (
                entity_type, key, label, field_type, options_code, required,
                show_in_list, display_order, sortable, filterable,
                condition_field, condition_value, column_width,
                display_locations, value_source, condition_rules, formula, default_value
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            entityType,
            key,
            String(body.label).trim(),
            String(body.field_type).trim(),
            body.field_type === 'SELECT' ? String(body.options_code || '').trim() : null,
            body.required ? 1 : 0,
            normalizedDisplayLocations.includes('LIST') ? 1 : 0,
            Number(body.display_order || 0),
            body.sortable ? 1 : 0,
            body.filterable ? 1 : 0,
            body.condition_field || null,
            body.condition_value || null,
            body.column_width ? Number(body.column_width) : null,
            // 序列化 JSON 字段
            JSON.stringify(normalizedDisplayLocations),
            normalizedValueSource,
            JSON.stringify(normalizedConditionRules),
            normalizedFormula,
            body.default_value || null
        );
        return { id: info.lastInsertRowid, key };
    })();
    res.json(created);
});

// PUT /api/custom-fields/:id - 更新自定义字段（支持新字段）
// Requirements: 1.1, 1.3, 3.1, 4.1, 5.1, 6.1
app.put('/api/custom-fields/:id', (req, res) => {
    const fieldId = Number(req.params.id);
    if (!Number.isInteger(fieldId) || fieldId <= 0) {
        return res.status(400).json({ error: '字段ID非法' });
    }

    const existing = db.prepare('SELECT * FROM custom_field_definitions WHERE id = ?').get(fieldId) as any;
    if (!existing) {
        return res.status(404).json({ error: '自定义字段不存在' });
    }

    const body = req.body || {};
    const rawDisplayLocations = body.display_locations ?? JSON.parse(existing.display_locations || '[]');
    const normalizedValueSource =
        typeof body.value_source === 'string' && body.value_source.trim()
            ? String(body.value_source).trim()
            : existing.value_source || 'INPUT';
    const rawConditionRules = body.condition_rules ?? JSON.parse(existing.condition_rules || '[]');
    const rawFormula = body.formula ?? existing.formula ?? '';
    const mergedData = {
        ...existing,
        ...body,
        entity_type: existing.entity_type,
        key: existing.key,
        field_type: existing.field_type,
        display_locations: rawDisplayLocations,
        value_source: normalizedValueSource,
        condition_rules: rawConditionRules,
        formula: rawFormula,
    };

    const violations = validateCustomFieldPayload(mergedData, {
        availableEnumCodes: getEnumCodes(),
        knownFieldTypes: buildCustomFieldTypeMap(existing.entity_type, fieldId),
    });
    if (violations.length > 0) {
        return res.status(400).json({
            error: getFirstRuleViolationMessage(violations),
            details: violations,
        });
    }

    const normalizedDisplayLocations = normalizeDisplayLocations(rawDisplayLocations);
    const normalizedConditionRules =
        normalizedValueSource === 'CONDITION'
            ? normalizeConditionRules(rawConditionRules)
            : [];
    const normalizedFormula =
        normalizedValueSource === 'FORMULA'
            ? String(rawFormula).trim()
            : null;
    
    db.prepare(`
        UPDATE custom_field_definitions SET 
            label = ?, required = ?, options_code = ?,
            show_in_list = ?, display_order = ?, sortable = ?, filterable = ?,
            condition_field = ?, condition_value = ?, column_width = ?,
            display_locations = ?, value_source = ?, condition_rules = ?, formula = ?, default_value = ?
        WHERE id = ?
    `).run(
        String(mergedData.label).trim(),
        mergedData.required ? 1 : 0,
        existing.field_type === 'SELECT' ? String(mergedData.options_code || '').trim() : null,
        normalizedDisplayLocations.includes('LIST') ? 1 : 0,
        Number(mergedData.display_order || 0),
        mergedData.sortable ? 1 : 0,
        mergedData.filterable ? 1 : 0,
        mergedData.condition_field || null,
        mergedData.condition_value || null,
        mergedData.column_width ? Number(mergedData.column_width) : null,
        // 序列化 JSON 字段
        JSON.stringify(normalizedDisplayLocations),
        normalizedValueSource,
        JSON.stringify(normalizedConditionRules),
        normalizedFormula,
        mergedData.default_value || null,
        fieldId
    );
    res.json({ success: true });
});

// DELETE /api/custom-fields/:id - 删除自定义字段
app.delete('/api/custom-fields/:id', (req, res) => { 
    db.prepare('DELETE FROM custom_field_definitions WHERE id=?').run(req.params.id); 
    res.json({ success: true }); 
});
app.get('/api/onetime', (req, res) => res.json(scopeFilter('ONE_TIME_PURCHASE', db.prepare('SELECT * FROM one_time_purchases ORDER BY id DESC').all() as any[])));
app.post('/api/onetime', (req, res) => {
    const body = req.body || {};
    const textViolations = [
        ...validateRequiredText(body.record_no, { field: 'record_no', label: '采购单号' }),
        ...validateRequiredText(body.project_name, { field: 'project_name', label: '项目名称' }),
        ...validateRequiredText(body.item_name, { field: 'item_name', label: '物品名称' }),
        ...validateRequiredText(body.consignee, { field: 'consignee', label: '收货人' }),
        ...validateRequiredText(body.address, { field: 'address', label: '收货地址' }),
        ...validateRequiredText(body.expected_date, { field: 'expected_date', label: '期望到货日期' }),
    ];
    if (textViolations.length > 0) {
        return res.status(400).json({ error: textViolations[0].message, details: textViolations });
    }

    const quantityViolations = validatePositiveQuantity(body.quantity, {
        field: 'quantity',
        label: '数量',
    });
    if (quantityViolations.length > 0) {
        return res.status(400).json({ error: quantityViolations[0].message, details: quantityViolations });
    }

    const unitPriceViolations = validateOptionalNonNegativeAmount(body.unit_price, {
        field: 'unit_price',
        label: '单价',
    });
    if (unitPriceViolations.length > 0) {
        return res.status(400).json({ error: unitPriceViolations[0].message, details: unitPriceViolations });
    }

    const quantity = Number(body.quantity);
    const unitPrice = Number(body.unit_price);
    const amt = calculateLineAmount(quantity, unitPrice);
    const info = db.prepare(`
        INSERT INTO one_time_purchases (
            record_no,
            project_name,
            consignee,
            address,
            expected_date,
            item_name,
            specification,
            unit,
            quantity,
            unit_price,
            amount,
            notes,
            created_by_id,
            owner_id
        ) VALUES (
            @record_no,
            @project_name,
            @consignee,
            @address,
            @expected_date,
            @item_name,
            @specification,
            'EA',
            @quantity,
            @unit_price,
            @amount,
            @notes,
            @created_by_id,
            @owner_id
        )
    `).run({
        ...body,
        created_by_id: actorId(),
        owner_id: actorId(),
        quantity,
        unit_price: unitPrice,
        amount: amt,
    });
    res.json({ id: info.lastInsertRowid });
});
app.get('/api/improvements', (req, res) => res.json(scopeFilter('IMPROVEMENT', db.prepare('SELECT * FROM improvement_suggestions ORDER BY id DESC').all() as any[])));
app.post('/api/improvements', (req, res) => {
    const body = req.body || {};

    const customerId = Number(body.customer_id);
    const terminalCustomerId = Number(body.terminal_customer_id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
        return res.status(400).json({ error: '请选择客户' });
    }
    if (!Number.isInteger(terminalCustomerId) || terminalCustomerId <= 0) {
        return res.status(400).json({ error: '请选择终端客户' });
    }

    const customer = getCustomerCompany(customerId);
    if (!customer) {
        return res.status(400).json({ error: '请选择有效客户' });
    }
    const terminal = getTerminalCustomerOfCompany(customerId, terminalCustomerId);
    if (!terminal) {
        return res.status(400).json({ error: '终端客户不属于该客户或不存在' });
    }
    const textViolations = [
        ...validateRequiredText(body.reporter, { field: 'reporter', label: '反馈人' }),
        ...validateRequiredText(body.defect_desc, { field: 'defect_desc', label: '缺陷描述' }),
        ...validateRequiredText(body.suggestion, { field: 'suggestion', label: '改进建议' }),
    ];
    if (textViolations.length > 0) {
        return res.status(400).json({ error: textViolations[0].message, details: textViolations });
    }

    const p = db.prepare('SELECT model_name FROM products WHERE id=?').get(body.product_model_id) as any;
    if (!p) {
        return res.status(404).json({ error: '产品型号不存在' });
    }

    db.prepare(`
        INSERT INTO improvement_suggestions (
            product_model_id,
            product_model_name,
            customer_id,
            customer_name,
            terminal_customer_id,
            terminal_customer_name,
            reporter,
            defect_desc,
            suggestion,
            status_id,
            created_at,
            created_by_id,
            owner_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        body.product_model_id,
        p.model_name,
        customerId,
        customer.name,
        terminalCustomerId,
        terminal.name,
        body.reporter,
        body.defect_desc,
        body.suggestion,
        'PENDING',
        new Date().toISOString().split('T')[0],
        actorId(),
        actorId()
    );

    res.json({ success: true });
});

// ============================================
// PAYMENT RECORDS API (付款记录)
// ============================================

// GET - List all payment records for a purchase contract
app.get('/api/purchase-contracts/:id/payments', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM purchase_contracts WHERE id=?').get(contractId);
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    
    // Return records sorted by created_at DESC (most recent first) as per Requirements 2.5
    const rows = db.prepare('SELECT * FROM payment_records WHERE contract_id = ? ORDER BY created_at DESC').all(contractId);
    res.json(rows);
});

// POST - Add a new payment record to a purchase contract
app.post('/api/purchase-contracts/:id/payments', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM purchase_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '采购合同不存在' });
    const operationBlockedMessage = getContractOperationalBlockMessage('PURCHASE', contract, '登记付款');
    if (operationBlockedMessage) {
        return res.status(409).json({ error: operationBlockedMessage });
    }
    
    const parsed = paymentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { amount, payment_date, payment_method, bank_info, remarks, term_id } = parsed.data as any;
    const financialSummary = getPurchaseFinancialSummary(contractId);
    const remainingAmount = Math.max(0, Number(contract.total_amount || 0) - Number(financialSummary.paid_amount || 0));
    const amountViolations = validateAmountNotExceedLimit(amount, remainingAmount, {
        field: 'amount',
        label: '付款金额',
        limitLabel: '合同剩余未付金额',
    });
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: amountViolations[0].message, details: amountViolations });
    }
    if (term_id) {
        try {
            financeService.assertWithinTerm('PURCHASE', contractId, Number(term_id), amount, 'settle');
        } catch (e: any) {
            return res.status(e.status || 400).json({ error: e.message });
        }
    }
    
    const tx = db.transaction(() => {
        // Insert payment record
        const info = db.prepare(`
            INSERT INTO payment_records (contract_id, amount, payment_date, payment_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'NORMAL')
        `).run(contractId, amount, payment_date, payment_method || null, bank_info || null, remarks || null, actorName(), actorId(), term_id ? Number(term_id) : null);
        
        const aggregates = syncPurchaseContractAggregates(contractId)!;
        
        // 记录操作日志 - Property 7: 操作自动留痕
        const paymentMethodLabel = payment_method || '未指定';
        logFinancialOperation(
            'PURCHASE_CONTRACT',
            contractId,
            'PAYMENT',
            amount,
            `付款方式: ${paymentMethodLabel}，付款日期: ${payment_date}`
        );
        
        return { id: info.lastInsertRowid, newPaidAmount: aggregates.paid_amount, paymentStatus: aggregates.payment_progress_id };
    });
    
    try {
        const result = tx();
        flowEngine.recheckAuto('PURCHASE', contractId);
        res.json({ 
            id: result.id, 
            paid_amount: result.newPaidAmount,
            payment_status: result.paymentStatus,
            ...financeResult('PURCHASE', contractId),
        });
    } catch (e: any) {
        console.error('付款记录创建失败', e);
        res.status(500).json({ error: '付款记录创建失败' });
    }
});

// ============================================
// RECEIPT RECORDS API (收款记录)
// ============================================

// GET - List all receipt records for a sales contract
app.get('/api/sales-contracts/:id/receipts', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT id FROM sales_contracts WHERE id=?').get(contractId);
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    
    // Return records sorted by created_at DESC (most recent first) as per Requirements 4.5
    const rows = db.prepare('SELECT * FROM receipt_records WHERE contract_id = ? ORDER BY created_at DESC').all(contractId);
    res.json(rows);
});

// POST - Add a new receipt record to a sales contract
app.post('/api/sales-contracts/:id/receipts', (req, res) => {
    const contractId = Number(req.params.id);
    const contract = db.prepare('SELECT * FROM sales_contracts WHERE id=?').get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '销售合同不存在' });
    const operationBlockedMessage = getContractOperationalBlockMessage('SALES', contract, '登记收款');
    if (operationBlockedMessage) {
        return res.status(409).json({ error: operationBlockedMessage });
    }
    
    const parsed = receiptCreateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { amount, receipt_date, receipt_method, bank_info, remarks, term_id } = parsed.data as any;
    const financialSummary = getSalesFinancialSummary(contractId);
    // 待确认的收款也占用剩余额度，避免重复登记
    const pendingReceipts = Number((db.prepare("SELECT COALESCE(SUM(amount), 0) AS a FROM receipt_records WHERE contract_id = ? AND confirm_status = 'PENDING'").get(contractId) as any).a || 0);
    const remainingAmount = Math.max(0, Number(contract.total_amount || 0) - Number(financialSummary.received_amount || 0) - pendingReceipts);
    const amountViolations = validateAmountNotExceedLimit(amount, remainingAmount, {
        field: 'amount',
        label: '收款金额',
        limitLabel: '合同剩余未收金额',
    });
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: amountViolations[0].message, details: amountViolations });
    }
    if (term_id) {
        try {
            financeService.assertWithinTerm('SALES', contractId, Number(term_id), amount, 'settle');
        } catch (e: any) {
            return res.status(e.status || 400).json({ error: e.message });
        }
    }
    const confirmStatus = receiptConfirmStatus(db);
    
    const tx = db.transaction(() => {
        // Insert receipt record
        const info = db.prepare(`
            INSERT INTO receipt_records (contract_id, amount, receipt_date, receipt_method, bank_info, remarks, operator, operator_id, created_at, term_id, record_kind, confirm_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'NORMAL', ?)
        `).run(contractId, amount, receipt_date, receipt_method || null, bank_info || null, remarks || null, actorName(), actorId(), term_id ? Number(term_id) : null, confirmStatus);
        if (confirmStatus === 'PENDING') notifyPendingReceipt(db, contract, Number(info.lastInsertRowid), amount);
        
        const aggregates = syncSalesContractAggregates(contractId)!;
        
        // 记录操作日志 - Property 7: 操作自动留痕
        const receiptMethodLabel = receipt_method || '未指定';
        logFinancialOperation(
            'SALES_CONTRACT',
            contractId,
            'RECEIPT',
            amount,
            `收款方式: ${receiptMethodLabel}，收款日期: ${receipt_date}${confirmStatus === 'PENDING' ? '（待财务确认）' : ''}`
        );
        
        return { id: info.lastInsertRowid, newReceivedAmount: aggregates.received_amount, receiptStatus: aggregates.receive_progress_id };
    });
    
    try {
        const result = tx();
        flowEngine.recheckAuto('SALES', contractId);
        res.json({ 
            id: result.id, 
            received_amount: result.newReceivedAmount,
            receipt_status: result.receiptStatus,
            confirm_status: confirmStatus,
            ...financeResult('SALES', contractId),
        });
    } catch (e: any) {
        console.error('收款记录创建失败', e);
        res.status(500).json({ error: '收款记录创建失败' });
    }
});

// ============================================
// INVOICE RECORDS API (发票记录)
// ============================================

// GET - List all invoice records for a contract
app.get('/api/contracts/:id/invoices', (req, res) => {
    const contractId = Number(req.params.id);
    const contractType = req.query.type as string;
    
    if (!contractType || !['PURCHASE', 'SALES'].includes(contractType)) {
        return res.status(400).json({ error: 'type 参数必须为 PURCHASE 或 SALES' });
    }
    
    // Verify contract exists
    const tableName = contractType === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
    const contract = db.prepare(`SELECT id FROM ${tableName} WHERE id=?`).get(contractId);
    if (!contract) return res.status(404).json({ error: '合同不存在' });
    
    // Return records sorted by created_at DESC (most recent first)
    const rows = db.prepare('SELECT * FROM invoice_records WHERE contract_id = ? AND contract_type = ? ORDER BY created_at DESC').all(contractId, contractType);
    res.json(rows);
});

// POST - Add a new invoice record to a contract
app.post('/api/contracts/:id/invoices', (req, res) => {
    const contractId = Number(req.params.id);
    const parsed = invoiceCreateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: '参数校验失败', details: parsed.error.flatten() });
    }
    const { contract_type, invoice_no, amount, invoice_date, invoice_type, remarks, term_id } = parsed.data as any;
    
    // Verify contract exists
    const tableName = contract_type === 'PURCHASE' ? 'purchase_contracts' : 'sales_contracts';
    const contract = db.prepare(`SELECT * FROM ${tableName} WHERE id=?`).get(contractId) as any;
    if (!contract) return res.status(404).json({ error: '合同不存在' });
    const operationBlockedMessage = getContractOperationalBlockMessage(contract_type as ContractTypeCode, contract, contract_type === 'PURCHASE' ? '登记到票' : '登记开票');
    if (operationBlockedMessage) {
        return res.status(409).json({ error: operationBlockedMessage });
    }
    const financialSummary = contract_type === 'PURCHASE'
        ? getPurchaseFinancialSummary(contractId)
        : getSalesFinancialSummary(contractId);
    const remainingAmount = Math.max(0, Number(contract.total_amount || 0) - Number(financialSummary.invoiced_amount || 0));
    const amountViolations = validateAmountNotExceedLimit(amount, remainingAmount, {
        field: 'amount',
        label: '发票金额',
        limitLabel: contract_type === 'PURCHASE' ? '合同剩余未到票金额' : '合同剩余未开票金额',
    });
    if (amountViolations.length > 0) {
        return res.status(400).json({ error: amountViolations[0].message, details: amountViolations });
    }
    
    if (term_id) {
        try {
            financeService.assertWithinTerm(contract_type as ContractTypeCode, contractId, Number(term_id), amount, 'invoice');
        } catch (e: any) {
            return res.status(e.status || 400).json({ error: e.message });
        }
    }

    // Check for duplicate invoice number
    const existingInvoice = db.prepare('SELECT id FROM invoice_records WHERE invoice_no = ?').get(invoice_no);
    if (existingInvoice) {
        return res.status(409).json({ error: '发票号已存在，请勿重复录入' });
    }
    
    const tx = db.transaction(() => {
        // Insert invoice record
        const info = db.prepare(`
            INSERT INTO invoice_records (contract_id, contract_type, invoice_no, amount, invoice_date, invoice_type, remarks, operator, operator_id, created_at, term_id, record_kind)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 'NORMAL')
        `).run(contractId, contract_type, invoice_no, amount, invoice_date, invoice_type || null, remarks || null, actorName(), actorId(), term_id ? Number(term_id) : null);
        
        const aggregates = contract_type === 'PURCHASE'
            ? syncPurchaseContractAggregates(contractId)!
            : syncSalesContractAggregates(contractId)!;
        const invoiceStatus = contract_type === 'PURCHASE'
            ? (aggregates.invoiced_amount >= Number(contract.total_amount || 0)
                ? 'COMPLETED'
                : aggregates.invoiced_amount > 0
                    ? 'PARTIAL'
                    : 'NOT_STARTED')
            : aggregates.invoice_progress_id;
        
        // 记录操作日志 - Property 7: 操作自动留痕
        const entityType = contract_type === 'PURCHASE' ? 'PURCHASE_CONTRACT' : 'SALES_CONTRACT';
        const actionType = contract_type === 'PURCHASE' ? 'INVOICE_IN' : 'INVOICE_OUT';
        const actionLabel = contract_type === 'PURCHASE' ? '到票' : '开票';
        logFinancialOperation(
            entityType as 'PURCHASE_CONTRACT' | 'SALES_CONTRACT',
            contractId,
            actionType,
            amount,
            `${actionLabel}，发票号: ${invoice_no}，发票日期: ${invoice_date}`
        );
        
        return { id: info.lastInsertRowid, newInvoicedAmount: aggregates.invoiced_amount, invoiceStatus };
    });
    
    try {
        const result = tx();
        flowEngine.recheckAuto(contract_type as ContractTypeCode, contractId);
        res.json({ 
            id: result.id, 
            invoiced_amount: result.newInvoicedAmount,
            invoice_status: result.invoiceStatus,
            ...financeResult(contract_type as ContractTypeCode, contractId),
        });
    } catch (e: any) {
        console.error('发票记录创建失败', e);
        res.status(500).json({ error: '发票记录创建失败' });
    }
});

// ============================================
// OPERATION LOGS API (操作日志)
// ============================================

/**
 * GET /api/operation-logs
 * 查询操作日志
 * 支持按实体类型和ID筛选
 * Requirements: 6.3
 */
app.get('/api/operation-logs', (req, res) => {
    const { entityType, entityId, action, limit = '50', offset = '0' } = req.query;
    
    let sql = 'SELECT * FROM operation_logs WHERE 1=1';
    const params: any[] = [];
    
    // 按实体类型筛选
    if (entityType) {
        sql += ' AND entity_type = ?';
        params.push(entityType);
    }
    
    // 按实体ID筛选
    if (entityId) {
        sql += ' AND entity_id = ?';
        params.push(Number(entityId));
    }
    
    // 按操作类型筛选
    if (action) {
        sql += ' AND action = ?';
        params.push(action);
    }
    
    // 按创建时间倒序排列
    sql += ' ORDER BY created_at DESC';
    
    // 分页
    sql += ' LIMIT ? OFFSET ?';
    params.push(Number(limit), Number(offset));
    
    try {
        const rows = db.prepare(sql).all(...params);
        
        // 获取总数（用于分页）
        let countSql = 'SELECT COUNT(*) as total FROM operation_logs WHERE 1=1';
        const countParams: any[] = [];
        
        if (entityType) {
            countSql += ' AND entity_type = ?';
            countParams.push(entityType);
        }
        if (entityId) {
            countSql += ' AND entity_id = ?';
            countParams.push(Number(entityId));
        }
        if (action) {
            countSql += ' AND action = ?';
            countParams.push(action);
        }
        
        const countResult = db.prepare(countSql).get(...countParams) as any;
        
        res.json({
            data: rows,
            total: countResult.total,
            limit: Number(limit),
            offset: Number(offset)
        });
    } catch (e: any) {
        console.error('查询操作日志失败', e);
        res.status(500).json({ error: '查询操作日志失败' });
    }
});

/**
 * GET /api/operation-logs/entity/:entityType/:entityId
 * 查询特定实体的操作日志
 * Requirements: 6.3
 */
app.get('/api/operation-logs/entity/:entityType/:entityId', (req, res) => {
    const { entityType, entityId } = req.params;
    
    if (!entityType || !entityId) {
        return res.status(400).json({ error: 'entityType 和 entityId 为必填项' });
    }
    
    try {
        const rows = db.prepare(`
            SELECT * FROM operation_logs 
            WHERE entity_type = ? AND entity_id = ?
            ORDER BY created_at DESC
        `).all(entityType, Number(entityId));
        
        res.json(rows);
    } catch (e: any) {
        console.error('查询操作日志失败', e);
        res.status(500).json({ error: '查询操作日志失败' });
    }
});

// ============================================
// DASHBOARD 增强 API
// Requirements: 7.1, 7.2, 7.3, 7.4
// ============================================

/**
 * GET /api/stats/dashboard-enhanced
 * 获取增强的 Dashboard 统计数据
 * Requirements: 7.1, 7.2, 7.3, 7.4
 * 
 * 返回:
 * - 采购执行概览（待入库合同数、待付款金额、待到票金额）
 * - 销售执行概览（待发货合同数、待收款金额、待开票金额）
 * - 维保预警（30天内到期的销售合同）
 * - 维修统计（按问题分类的数量分布、高频故障产品 Top5）
 */
app.get('/api/stats/dashboard-enhanced', (req, res) => {
    try {
        // ============================================
        // 1. 采购执行概览 (Requirements: 7.1)
        // ============================================
        
        // 待入库合同数：有明细行但未全部入库的采购合同
        const pendingDeliveryResult = db.prepare(`
            SELECT COUNT(DISTINCT pc.id) as count
            FROM purchase_contracts pc
            INNER JOIN purchase_contract_lines pcl ON pc.id = pcl.contract_id
            GROUP BY pc.id
            HAVING SUM(pcl.quantity) > SUM(pcl.delivered_quantity)
        `).all() as any[];
        const pendingDeliveryCount = pendingDeliveryResult.length;
        
        // 待付款金额：所有采购合同的 (合同总额 - 已付款金额) 之和
        // Property 10: Dashboard 统计数据一致性
        const pendingPaymentResult = db.prepare(`
            SELECT COALESCE(SUM(total_amount - COALESCE(paid_amount, 0)), 0) as amount
            FROM purchase_contracts
            WHERE total_amount > COALESCE(paid_amount, 0)
        `).get() as any;
        const pendingPaymentAmount = pendingPaymentResult?.amount || 0;
        
        // 待到票金额：所有采购合同的 (合同总额 - 已到票金额) 之和
        const pendingPurchaseInvoiceResult = db.prepare(`
            SELECT COALESCE(SUM(total_amount - COALESCE(invoiced_amount, 0)), 0) as amount
            FROM purchase_contracts
            WHERE total_amount > COALESCE(invoiced_amount, 0)
        `).get() as any;
        const pendingPurchaseInvoiceAmount = pendingPurchaseInvoiceResult?.amount || 0;
        
        // ============================================
        // 2. 销售执行概览 (Requirements: 7.2)
        // ============================================
        
        // 待发货合同数：有明细行但未全部发货的销售合同
        const pendingShipmentResult = db.prepare(`
            SELECT COUNT(DISTINCT sc.id) as count
            FROM sales_contracts sc
            INNER JOIN sales_contract_lines scl ON sc.id = scl.contract_id
            GROUP BY sc.id
            HAVING SUM(scl.quantity) > SUM(scl.shipped_quantity)
        `).all() as any[];
        const pendingShipmentCount = pendingShipmentResult.length;
        
        // 待收款金额：所有销售合同的 (合同总额 - 已收款金额) 之和
        const pendingReceiptResult = db.prepare(`
            SELECT COALESCE(SUM(total_amount - COALESCE(received_amount, 0)), 0) as amount
            FROM sales_contracts
            WHERE total_amount > COALESCE(received_amount, 0)
        `).get() as any;
        const pendingReceiptAmount = pendingReceiptResult?.amount || 0;
        
        // 待开票金额：所有销售合同的 (合同总额 - 已开票金额) 之和
        const pendingSalesInvoiceResult = db.prepare(`
            SELECT COALESCE(SUM(total_amount - COALESCE(invoiced_amount, 0)), 0) as amount
            FROM sales_contracts
            WHERE total_amount > COALESCE(invoiced_amount, 0)
        `).get() as any;
        const pendingSalesInvoiceAmount = pendingSalesInvoiceResult?.amount || 0;
        
        // ============================================
        // 3. 维保预警 (Requirements: 7.3)
        // Property 9: 维保预警筛选正确性
        // *For any* 维保到期预警查询，返回的合同应满足维保结束日期在当前日期后30天内
        // ============================================
        
        const today = new Date();
        const todayStr = today.toISOString().split('T')[0];
        const thirtyDaysLater = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000);
        const thirtyDaysLaterStr = thirtyDaysLater.toISOString().split('T')[0];
        
        const warrantyExpiringResult = db.prepare(`
            SELECT 
                id as contract_id,
                contract_no,
                sign_company_name as customer_name,
                warranty_end_date,
                CAST(julianday(warranty_end_date) - julianday(?) AS INTEGER) as days_remaining
            FROM sales_contracts
            WHERE warranty_end_date IS NOT NULL
              AND warranty_end_date >= ?
              AND warranty_end_date <= ?
            ORDER BY warranty_end_date ASC
        `).all(todayStr, todayStr, thirtyDaysLaterStr) as any[];
        
        // ============================================
        // 4. 维修统计 (Requirements: 7.4)
        // ============================================
        
        // 按问题分类统计数量
        const repairByCategoryResult = db.prepare(`
            SELECT 
                COALESCE(problem_category, 'OTHER') as category,
                COUNT(*) as count
            FROM repair_tickets
            GROUP BY problem_category
            ORDER BY count DESC
        `).all() as any[];
        
        // 高频故障产品 Top5
        const topProductsResult = db.prepare(`
            SELECT 
                product_name,
                COUNT(*) as count
            FROM repair_tickets
            WHERE product_name IS NOT NULL AND product_name != ''
            GROUP BY product_name
            ORDER BY count DESC
            LIMIT 5
        `).all() as any[];
        
        // ============================================
        // 5. 退货统计 (Requirements: 7.1, 7.2)
        // ============================================
        
        // 待处理退货数量（待收货、已收货待检）
        const pendingReturnResult = db.prepare(`
            SELECT COUNT(*) as count
            FROM return_orders
            WHERE status IN ('PENDING', 'RECEIVED')
        `).get() as any;
        const pendingReturnCount = pendingReturnResult?.count || 0;
        
        // 按退货类型分类统计（数量和金额）
        const returnByTypeResult = db.prepare(`
            SELECT 
                type,
                CASE type
                    WHEN 'REFUND' THEN '退款'
                    WHEN 'REPLACEMENT' THEN '换货补发'
                    ELSE type
                END as type_label,
                COUNT(*) as count,
                COALESCE(SUM(actual_deduction), 0) as total_amount
            FROM return_orders
            GROUP BY type
            ORDER BY count DESC
        `).all() as any[];
        
        // ============================================
        // 6. 借出统计 (Requirements: 7.3)
        // ============================================
        
        // 当前借出设备数量（状态为 ACTIVE 的借出单）
        const activeLoanResult = db.prepare(`
            SELECT COUNT(*) as count
            FROM loan_orders
            WHERE status = 'ACTIVE'
        `).get() as any;
        const activeLoanCount = activeLoanResult?.count || 0;
        
        // 逾期借出数量（状态为 ACTIVE 且 due_date < 当前日期）
        const overdueLoanResult = db.prepare(`
            SELECT COUNT(*) as count
            FROM loan_orders
            WHERE status = 'ACTIVE'
              AND due_date IS NOT NULL
              AND due_date < ?
        `).get(todayStr) as any;
        const overdueLoanCount = overdueLoanResult?.count || 0;
        
        // 即将到期的出借合同（7天内）
        const sevenDaysLater = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
        const sevenDaysLaterStr = sevenDaysLater.toISOString().split('T')[0];
        
        const expiringContractsResult = db.prepare(`
            SELECT 
                id as contract_id,
                contract_no,
                customer_name,
                end_date,
                CAST(julianday(end_date) - julianday(?) AS INTEGER) as days_remaining
            FROM loan_contracts
            WHERE status = 'ACTIVE'
              AND end_date IS NOT NULL
              AND end_date >= ?
              AND end_date <= ?
            ORDER BY end_date ASC
        `).all(todayStr, todayStr, sevenDaysLaterStr) as any[];
        
        // ============================================
        // 组装返回数据
        // ============================================
        
        const result = {
            purchase: {
                pendingDeliveryCount,
                pendingPaymentAmount,
                pendingInvoiceAmount: pendingPurchaseInvoiceAmount
            },
            sales: {
                pendingShipmentCount,
                pendingReceiptAmount,
                pendingInvoiceAmount: pendingSalesInvoiceAmount
            },
            warrantyExpiring: warrantyExpiringResult,
            repairStats: {
                byCategory: repairByCategoryResult,
                topProducts: topProductsResult
            },
            returnStats: {
                pendingCount: pendingReturnCount,
                byType: returnByTypeResult
            },
            loanStats: {
                activeCount: activeLoanCount,
                overdueCount: overdueLoanCount,
                expiringContracts: expiringContractsResult
            }
        };
        
        res.json(result);
    } catch (e: any) {
        console.error('获取增强统计数据失败', e);
        res.status(500).json({ error: '获取增强统计数据失败' });
    }
});

/**
 * GET /api/stats/warranty-expiring
 * 单独查询维保预警列表
 * Requirements: 7.3
 * 
 * Query params:
 * - days: 预警天数，默认30天
 */
app.get('/api/stats/warranty-expiring', (req, res) => {
    try {
        const days = Number(req.query.days) || 30;
        
        const today = new Date();
        const todayStr = today.toISOString().split('T')[0];
        const futureDate = new Date(today.getTime() + days * 24 * 60 * 60 * 1000);
        const futureDateStr = futureDate.toISOString().split('T')[0];
        
        const result = db.prepare(`
            SELECT 
                id as contract_id,
                contract_no,
                sign_company_name as customer_name,
                project_name,
                warranty_end_date,
                CAST(julianday(warranty_end_date) - julianday(?) AS INTEGER) as days_remaining
            FROM sales_contracts
            WHERE warranty_end_date IS NOT NULL
              AND warranty_end_date >= ?
              AND warranty_end_date <= ?
            ORDER BY warranty_end_date ASC
        `).all(todayStr, todayStr, futureDateStr);
        
        res.json(result);
    } catch (e: any) {
        console.error('查询维保预警失败', e);
        res.status(500).json({ error: '查询维保预警失败' });
    }
});

/**
 * GET /api/stats/repair-stats
 * 单独查询维修问题统计
 * Requirements: 7.4
 */
app.get('/api/stats/repair-stats', (req, res) => {
    try {
        // 按问题分类统计数量
        const byCategory = db.prepare(`
            SELECT 
                COALESCE(problem_category, 'OTHER') as category,
                COUNT(*) as count
            FROM repair_tickets
            GROUP BY problem_category
            ORDER BY count DESC
        `).all();
        
        // 高频故障产品 Top5
        const topProducts = db.prepare(`
            SELECT 
                product_name,
                COUNT(*) as count
            FROM repair_tickets
            WHERE product_name IS NOT NULL AND product_name != ''
            GROUP BY product_name
            ORDER BY count DESC
            LIMIT 5
        `).all();
        
        res.json({
            byCategory,
            topProducts
        });
    } catch (e: any) {
        console.error('查询维修统计失败', e);
        res.status(500).json({ error: '查询维修统计失败' });
    }
});

let server: ReturnType<typeof app.listen> | null = null;
let stopFlowScheduler: (() => void) | null = null;

/** 供测试按指定时间跑一次合同流程调度 */
export const runFlowScheduler = (now?: Date) => runFlowSchedulerOnce(flowEngine, now);
/** 供测试：通知分发、每日扫描、早报 / 周报、一次完整调度 */
export const runDispatcherOnce = (now?: Date) => notifyService.runOnce(now);
export const runNotifyScan = (now?: Date) => runDailyScan(db, notifyService, now);
export const runDigest = (kind: 'DAILY' | 'WEEKLY', now?: Date) =>
    kind === 'DAILY' ? runDailyDigest(db, notifyService, digestDeps, now) : runWeeklyDigest(db, notifyService, digestDeps, now);
export const runNotifyTickAt = (now: Date) => runNotifyTick(db, notifyService, digestDeps, now, () => flowEngine.calendar());
export { setChannelAdapters } from './notify';
/** 供测试：生成设备码校验码 */
export const deviceCodeSig = (sn: string) => signDeviceCode(sn, qrSecret(), (key, msg) => new Uint8Array(createHmac('sha256', key).update(msg).digest()));

/** 供测试：按指定时间跑一次仓储调度（确认环节超时、每日仓储提醒） */
export const runWarehouseJobsAt = (now?: Date) => runWarehouseJobs(db, warehouseJobDeps, now);
export const runSiteJobs = (now?: Date) => runSiteJobsAt(db, site, flowEngine.calendar(), now);
export { site as siteServices };

/** 供测试按指定时间跑一次款项到期提醒 */
export const runFinanceScheduler = (now?: Date) => runPaymentTermScheduler(db, financeService, now);

/** 供测试检查路由权限表覆盖全部接口 */
export { app };

export const startServer = (port: number = PORT) => {
    if (server) return server;
    startAuthJobs(db);
    const stopFlow = startFlowScheduler(flowEngine);
    // 款项到期提醒：每小时检查一次，同一款项同一类提醒一天最多一次
    const runTerms = () => {
        try {
            runPaymentTermScheduler(db, financeService);
        } catch (e) {
            console.error('款项到期提醒失败', e);
        }
    };
    const termTimer = setInterval(runTerms, 60 * 60 * 1000);
    termTimer.unref?.();
    runTerms();
    // 通知调度：EMS_NO_LISTEN=1（测试）时不自动启动，测试用 runDispatcherOnce / runNotifyTickAt 指定时间驱动
    const stopNotify = process.env.EMS_NO_LISTEN === '1' ? () => undefined : startNotifyJobs(db, notifyService, digestDeps, () => flowEngine.calendar());
    const stopWarehouse = process.env.EMS_NO_LISTEN === '1' ? () => undefined : startWarehouseJobs(db, warehouseJobDeps);
    const stopSite = process.env.EMS_NO_LISTEN === '1' ? () => undefined : startSiteJobs(db, site, () => flowEngine.calendar());
    stopFlowScheduler = () => {
        stopFlow();
        clearInterval(termTimer);
        stopNotify();
        stopWarehouse();
        stopSite();
    };
    server = app.listen(port, () => {
        const actualPort = (server?.address() as any)?.port ?? port;
        console.log(`EMS Backend running on http://localhost:${actualPort}`);
    });
    return server;
};

export const stopServer = () => {
    stopAuthJobs();
    stopFlowScheduler?.();
    stopFlowScheduler = null;
    if (!server) return;
    server.close();
    server = null;
};

export const closeDb = () => {
    try {
        db.close();
    } catch (e) {
        // Ignore close errors (mainly for tests teardown)
    }
};

// 默认：作为开发服务启动。测试环境可通过 EMS_NO_LISTEN=1 禁止自动监听。
if (process.env.EMS_NO_LISTEN !== '1') {
    startServer(PORT);
}
