// 测试辅助：带 Cookie 的接口客户端（登录模式测试用）
export class ApiClient {
  cookie = '';

  constructor(private baseUrl: () => string) {}

  async call(apiPath: string, init: { method?: string; body?: unknown } = {}) {
    const res = await fetch(`${this.baseUrl()}${apiPath}`, {
      method: init.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = /ems_session=([^;]*)/.exec(setCookie);
      if (m) this.cookie = m[1] ? `ems_session=${m[1]}` : '';
    }
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // 非 JSON
    }
    return { status: res.status, data };
  }

  async ok<T = any>(apiPath: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const { status, data } = await this.call(apiPath, init);
    if (status >= 400) throw new Error(`${init.method || 'GET'} ${apiPath} → ${status}: ${data?.error ?? data}`);
    return data as T;
  }

  login(mobile: string, password: string, client: 'PC' | 'MOBILE' = 'PC') {
    return this.call('/auth/login', { method: 'POST', body: { mobile, password, client } });
  }
}

/** 1×1 像素 PNG（附件上传测试用） */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
