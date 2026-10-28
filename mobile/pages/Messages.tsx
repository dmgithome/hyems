// 消息中心：按类别筛选、全部已读、点击打开关联单据
import React, { useEffect, useState } from 'react';
import { go, http, shortTime } from '../lib';
import { Card, Empty, Item, Page, useApp } from '../ui';

const CATS = [
  { code: '', label: '全部' },
  { code: 'FLOW', label: '审批与流程' },
  { code: 'MONEY', label: '款项' },
  { code: 'DEVICE', label: '设备、仓储与售后' },
  { code: 'SYSTEM', label: '系统' },
];

export function MessagesPage() {
  const { setUnread, toast } = useApp();
  const initial = new URLSearchParams(window.location.hash.split('?')[1] || '').get('category') || '';
  const [category, setCategory] = useState(initial);
  const [data, setData] = useState<any>(null);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<any[]>([]);

  const load = async (p = 1, cat = category) => {
    const r = await http<any>(`/notifications?page=${p}&page_size=30${cat ? `&category=${cat}` : ''}`);
    setData(r);
    setUnread(r.unread);
    setItems((prev) => (p === 1 ? r.items : [...prev, ...r.items]));
    setPage(p);
  };

  useEffect(() => {
    void load(1, category).catch((e) => toast(e.message));
  }, [category]);

  const open = async (n: any) => {
    if (!n.read_at) {
      await http('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).catch(() => undefined);
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
      setUnread(Math.max(0, (data?.unread ?? 1) - 1));
    }
    go(n.link_path);
  };

  const readAll = async () => {
    await http('/notifications/read', { method: 'POST', body: { all: true, category: category || undefined } });
    toast('已全部标为已读');
    await load(1);
  };

  return (
    <Page title="消息" backable={false} right={<button className="m-btn sm" onClick={readAll}>全部已读</button>}>
      <div className="m-tabs">
        {CATS.map((c) => (
          <button key={c.code} className={`m-tab ${category === c.code ? 'on' : ''}`} onClick={() => setCategory(c.code)}>
            {c.label}
            {c.code && data?.unread_by_category?.[c.code] ? ` ${data.unread_by_category[c.code]}` : ''}
          </button>
        ))}
      </div>
      <Card>
        {!data ? <Empty>加载中…</Empty> : items.length === 0 ? <Empty>没有消息</Empty> : (
          <div className="m-list">
            {items.map((n) => (
              <Item
                key={n.id}
                unread={!n.read_at}
                onClick={() => void open(n)}
                title={<>{n.urgent && <span className="m-pill bad">必达</span>} {n.title}</>}
                sub={`${shortTime(n.created_at)}${n.content ? ` · ${n.content}` : ''}`}
              />
            ))}
          </div>
        )}
        {data && items.length < data.total && <button className="m-btn block" onClick={() => void load(page + 1)}>加载更多</button>}
      </Card>
      <p className="m-muted m-small" style={{ textAlign: 'center' }}>消息保留 180 天</p>
    </Page>
  );
}

