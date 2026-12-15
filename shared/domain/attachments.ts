// --------------------------------------------
// 附件种类（S3 规格的 ATTACHMENT_KIND；S2 起用于流程环节必传附件与线下签字页）
// --------------------------------------------
export const ATTACHMENT_KINDS: Array<{ code: string; label: string }> = [
  { code: 'CONTRACT_DRAFT', label: '合同草稿' },
  { code: 'OUR_SEALED', label: '我方盖章版' },
  { code: 'SIGNED_COPY', label: '双方盖章版' },
  { code: 'SUPPLEMENT', label: '补充协议' },
  { code: 'QUOTATION', label: '报价单' },
  { code: 'DELIVERY_NOTE', label: '送货单' },
  { code: 'SIGNOFF', label: '签收单' },
  { code: 'ACCEPTANCE', label: '验收单' },
  { code: 'INVOICE', label: '发票' },
  { code: 'PAYMENT_VOUCHER', label: '收付款回单' },
  { code: 'OFFLINE_APPROVAL', label: '线下签字页' },
  { code: 'SITE_PHOTO', label: '现场照片' },
  { code: 'SITE_SIGNATURE', label: '院方签名' },
  { code: 'RESPONSIBILITY', label: '责任确认书' },
  { code: 'SELF_CHECK', label: '配置适配性自查表' },
  { code: 'EMERGENCY_PLAN', label: '应急制度' },
  { code: 'SOP_DOC', label: 'SOP 作业指导书' },
  { code: 'TRAINING_MATERIAL', label: '培训课件 / 讲义' },
  { code: 'EXAM_EVIDENCE', label: '考核留痕附件' },
  { code: 'SCREENSHOT', label: '系统截图 / 对账单' },
  { code: 'OTHER', label: '其他' },
];

export const attachmentKindLabel = (code: string | null | undefined) =>
  ATTACHMENT_KINDS.find((k) => k.code === code)?.label ?? code ?? '';

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

/** 允许的文件类型（按文件头识别，不信任扩展名）：PDF、JPG、PNG、WEBP、HEIC、DOCX、XLSX */
export const ATTACHMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.docx,.xlsx,application/pdf,image/*';

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...Array.from(b.subarray(from, to)));

export function sniffMime(head: Uint8Array, fileName = ''): string | null {
  const b = head;
  const ext = fileName.toLowerCase().split('.').pop() || '';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 4 && ascii(b, 0, 4) === '%PDF') return 'application/pdf';
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'mif1', 'msf1', 'heis'].includes(ascii(b, 8, 12))) return 'image/heic';
  // DOCX / XLSX 都是 ZIP 包：文件头为 PK\x03\x04，再按扩展名区分
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return null;
}
