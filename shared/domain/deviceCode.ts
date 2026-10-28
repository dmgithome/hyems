// --------------------------------------------
// 设备二维码（S4）：访问地址 + 序列号 + 校验码；校验码防止改序列号批量查询
// 签名算法由调用方注入（后端用 node:crypto），本文件保持可在浏览器中使用
// --------------------------------------------

/** HMAC-SHA256：返回原始字节 */
export type HmacSha256 = (key: string, message: string) => Uint8Array;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** 校验码：HMAC-SHA256(序列号) 的 base32 前 8 位 */
export function signDeviceCode(sn: string, secret: string, hmac: HmacSha256): string {
  return base32(hmac(secret, `ems-device:${sn}`)).slice(0, 8);
}

/** 常量时间比较，避免按字符猜测 */
export function verifyDeviceCode(sn: string, sig: string, secret: string, hmac: HmacSha256): boolean {
  if (!sn || typeof sig !== 'string' || sig.length !== 8) return false;
  const expected = signDeviceCode(sn, secret, hmac);
  let diff = 0;
  for (let i = 0; i < 8; i++) diff |= expected.charCodeAt(i) ^ sig.toUpperCase().charCodeAt(i);
  return diff === 0;
}

/** 二维码内容：{base}/mobile.html#/d/{sn}?k={sig}；不含账号、密码等任何受限信息 */
export function deviceCodeUrl(baseUrl: string, sn: string, sig: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/mobile.html#/d/${encodeURIComponent(sn)}?k=${sig}`;
}

export type ScanResult = { kind: 'DEVICE_CODE'; sn: string; sig: string } | { kind: 'RAW'; value: string };

/** 扫码内容解析：设备码取出序列号与校验码；其他（铭牌条码、手动输入）按原文 */
export function parseScanText(text: string): ScanResult {
  const raw = String(text ?? '').trim();
  const m = /#\/d\/([^?#\s]+)\?(?:[^#\s]*&)?k=([A-Za-z2-7]{8})/.exec(raw);
  if (m) {
    let sn = m[1];
    try {
      sn = decodeURIComponent(m[1]);
    } catch {
      // 保留原文
    }
    return { kind: 'DEVICE_CODE', sn, sig: m[2].toUpperCase() };
  }
  // 微信扫条码时返回 "CODE_128,XXXX"
  const barcode = /^[A-Z_0-9]+,(.+)$/.exec(raw);
  return { kind: 'RAW', value: (barcode ? barcode[1] : raw).trim() };
}
