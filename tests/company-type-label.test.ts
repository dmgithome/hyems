import { describe, expect, it } from 'vitest';
import { getCompanyTypeLabel } from '../shared/domain/company';

describe('getCompanyTypeLabel', () => {
  const companyTypeItems = [
    { id: 'SUPPLIER', label: '供应商' },
    { id: 'CUSTOMER', label: '客户' },
    { id: 'TERMINAL_CUSTOMER', label: '终端客户' },
  ];

  it('只按 type_code 推导显示标签', () => {
    const label = getCompanyTypeLabel(
      {
        type_code: 'CUSTOMER',
        company_type_name: 'N/A',
      } as any,
      companyTypeItems,
    );

    expect(label).toBe('客户');
  });

  it('缺少 type_code 时不应反向依赖 company_type_name', () => {
    const label = getCompanyTypeLabel(
      {
        company_type_name: '客户',
      } as any,
      companyTypeItems,
    );

    expect(label).toBeUndefined();
  });
});
