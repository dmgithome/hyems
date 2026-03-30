export interface EnumLabelItem {
  id: string;
  label: string;
}

export interface CompanyTypeSource {
  type_code?: string | null;
}

/**
 * 合作伙伴类型的唯一事实源是 type_code。
 * 显示标签必须按 type_code 从 COMPANY_TYPE 字典推导，不能反向依赖 company_type_name。
 */
export const getCompanyTypeLabel = (
  company: CompanyTypeSource,
  companyTypeItems?: readonly EnumLabelItem[],
): string | undefined => {
  const typeCode = typeof company.type_code === 'string' ? company.type_code.trim() : '';
  if (!typeCode) return undefined;
  return companyTypeItems?.find((item) => item.id === typeCode)?.label;
};
