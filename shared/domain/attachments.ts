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
  { code: 'OTHER', label: '其他' },
];

export const attachmentKindLabel = (code: string | null | undefined) =>
  ATTACHMENT_KINDS.find((k) => k.code === code)?.label ?? code ?? '';

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

/** 按文件头识别类型（不信任扩展名）：jpg、png、webp、pdf */
export function sniffMime(head: Uint8Array): string | null {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  return null;
}
