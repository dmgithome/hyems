// 扫码：微信内用 JS-SDK 扫一扫（二维码 + 条码）；手机浏览器用摄像头识别（支持 BarcodeDetector 时）；始终可手动输入
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, ScanLine } from 'lucide-react';
import { go, http, inWechat, loadWx } from '../lib';
import { Card, Page, useApp } from '../ui';

const Detector = (window as any).BarcodeDetector;

/** 摄像头连续识别；返回停止函数 */
export function CameraScanner({ onCode, paused }: { onCode: (text: string) => void; paused?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const last = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  useEffect(() => {
    if (!Detector) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let detector: any;
    (async () => {
      try {
        detector = new Detector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'data_matrix'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const tick = async () => {
          if (stopped || !videoRef.current) return;
          if (!paused && videoRef.current.readyState >= 2) {
            const codes = await detector.detect(videoRef.current).catch(() => []);
            const text = codes[0]?.rawValue;
            // 同一个码 2 秒内只算一次
            if (text && (text !== last.current.text || Date.now() - last.current.at > 2000)) {
              last.current = { text, at: Date.now() };
              navigator.vibrate?.(60);
              onCode(text);
            }
          }
          window.setTimeout(tick, 250);
        };
        void tick();
      } catch (e: any) {
        setError(e?.name === 'NotAllowedError' ? '未允许使用摄像头，请手动输入' : '无法打开摄像头，请手动输入');
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [paused]);
  if (!Detector) return null;
  return (
    <div className="m-stack">
      <div className="m-scanner"><video ref={videoRef} playsInline muted /><div className="m-frame" /></div>
      {error && <div className="m-banner bad">{error}</div>}
    </div>
  );
}

/** 微信扫一扫（单次） */
export async function wechatScan(): Promise<string | null> {
  const wx = await loadWx();
  if (!wx) return null;
  return new Promise((resolve) => {
    wx.scanQRCode({ needResult: 1, scanType: ['qrCode', 'barCode'], success: (r: any) => resolve(String(r.resultStr || '')), fail: () => resolve(null), cancel: () => resolve(null) });
  });
}

export function ScanPage() {
  const { toast, can } = useApp();
  const then = new URLSearchParams(window.location.hash.split('?')[1] || '').get('then');
  const [manual, setManual] = useState('');
  const [notFound, setNotFound] = useState<{ sn: string; can_inbound: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const wechat = inWechat();

  const resolve = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await http<any>(`/scan/resolve?text=${encodeURIComponent(text.trim())}`);
      if (!r.found) {
        setNotFound({ sn: r.sn, can_inbound: r.can_inbound });
        return;
      }
      setNotFound(null);
      go(then === 'repair' ? `#/repair/new?sn=${encodeURIComponent(r.sn)}` : r.link_path);
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (wechat) void wechatScan().then((t) => t && resolve(t));
  }, []);

  return (
    <Page title={then === 'repair' ? '扫码报修' : '扫一扫'} backable={Boolean(then)}>
      {wechat ? (
        <button className="m-btn primary block" onClick={() => void wechatScan().then((t) => t && resolve(t))}><ScanLine size={18} />扫设备二维码 / 序列号条码</button>
      ) : (
        <CameraScanner onCode={(t) => void resolve(t)} paused={busy} />
      )}
      {!wechat && !Detector && <div className="m-banner">当前浏览器不支持直接扫码，请在微信内打开，或手动输入序列号。</div>}
      <Card title={<><Keyboard size={16} />手动输入序列号</>}>
        <form className="m-row" onSubmit={(e) => { e.preventDefault(); void resolve(manual); }}>
          <input className="m-input m-grow" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="设备铭牌上的序列号" autoCapitalize="characters" />
          <button className="m-btn primary" disabled={busy || !manual.trim()}>查询</button>
        </form>
      </Card>
      {notFound && (
        <Card>
          <div className="m-banner bad">未找到该设备：<span className="m-mono">{notFound.sn}</span></div>
          {notFound.can_inbound && can('stock.inbound') && (
            <button className="m-btn block" style={{ marginTop: 10 }} onClick={() => go('#/stock/IN')}>去入库</button>
          )}
        </Card>
      )}
    </Page>
  );
}
