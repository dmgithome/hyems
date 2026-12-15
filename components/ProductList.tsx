


import React, { useEffect, useState } from 'react';
import { Can } from './Can';
import { api } from '../services/api';
import { ProductModel, BOMItem, Company } from '../types';
import { Search, Plus, List, Trash2, Edit, Layers, Box } from 'lucide-react';
import { Modal } from './Modal';
import { EnumSelect } from './EnumSelect';
import { ConfirmDialog } from './ConfirmDialog';
import { toast } from 'sonner';
import { useCan } from '../store/useStore';
import { TRACK_MODE_LABELS, type TrackMode } from '../shared/domain/inventory';
import { DEVICE_CATEGORY_LABELS, type DeviceCategory } from '../shared/domain/siteOps';

/** 库存设置（S5）：安全 / 最高库存按全部计入可用的仓库合计 */
interface StockForm {
  track_mode: TrackMode;
  unit: string;
  safety_qty: string;
  max_qty: string;
}

const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

export const ProductList: React.FC = () => {
  const [products, setProducts] = useState<ProductModel[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  
  // BOM state
  const [bomRows, setBomRows] = useState<BOMItem[]>([]);
  const canEditProduct = useCan('product.edit');
  const [stockForm, setStockForm] = useState<StockForm>({ track_mode: 'SERIAL', unit: '', safety_qty: '', max_qty: '' });
  const [savingStock, setSavingStock] = useState(false);
  const editingProduct = editId ? products.find(p => p.id === editId) : undefined;

  const [formData, setFormData] = useState({
    model_name: '',
    model_code: '',
    version: '',
    manufacturer: '',
    specs: '',
    description: '',
    standard_price: 0,
    material_attribute: 'FINISHED' as 'FINISHED' | 'PART',
    // 管理方式（S5）：新建时选择；之后在“库存设置”中修改（已有库存或单据时不能改）
    track_mode: 'SERIAL' as TrackMode,
    unit: ''
  });

  const loadData = () => {
    setIsLoading(true);
    Promise.all([api.getProducts(), api.getCompanies()])
      .then(([productData, companyData]) => {
        setProducts(productData);
        setCompanies(companyData);
      })
      .catch((err: any) => {
        toast.error(err?.message || '加载失败');
      })
      .finally(() => setIsLoading(false));
  };

  useEffect(() => {
    loadData();
  }, []);

  // 现场运维（S6）：设备类别决定巡查检查项与计划规则，单独保存
  const handleDeviceCategory = async (product: ProductModel, value: string) => {
    const category = (value || null) as DeviceCategory | null;
    try {
      const saved = await api.setProductDeviceCategory(product.id, category);
      setProducts((prev) => prev.map((p) => (p.id === product.id ? { ...p, device_category: saved.device_category } : p)));
      toast.success(`${product.model_name} 设备类别已设为“${category ? DEVICE_CATEGORY_LABELS[category] : '未设置'}”`);
    } catch (err: any) {
      toast.error(err?.message || '设置设备类别失败');
    }
  };

  const manufacturerCompanies = companies.filter(c => c.type_code === 'MANUFACTURER');
  const manufacturerNameSet = new Set(manufacturerCompanies.map(c => c.name));
  const showUnknownManufacturer = Boolean(formData.manufacturer) && !manufacturerNameSet.has(formData.manufacturer);

  const openCreate = () => {
      setFormData({ 
          model_name: '', model_code: '', version: '', manufacturer: '', specs: '', description: '',
          material_attribute: 'FINISHED', standard_price: 0, track_mode: 'SERIAL', unit: ''
      });
      setBomRows([]);
      setEditId(null);
      setIsEditMode(false);
      setIsModalOpen(true);
  };

  const openEdit = (product: ProductModel) => {
      setFormData({
          model_name: product.model_name,
          model_code: product.model_code,
          version: product.version,
          manufacturer: product.manufacturer || '',
          specs: product.specs || '',
          description: product.description || '',
          material_attribute: product.material_attribute || 'FINISHED',
          standard_price: product.standard_price || 0,
          track_mode: product.track_mode || 'SERIAL',
          unit: product.unit || ''
      });
      setStockForm({
          track_mode: product.track_mode || 'SERIAL',
          unit: product.unit || '',
          safety_qty: product.safety_qty != null ? String(product.safety_qty) : '',
          max_qty: product.max_qty != null ? String(product.max_qty) : ''
      });
      setBomRows(product.bom ? [...product.bom] : []);
      setEditId(product.id);
      setIsEditMode(true);
      setIsModalOpen(true);
  };

  const handleDelete = (id: number) => {
      setConfirmDeleteId(id);
  };

  const confirmDelete = async () => {
      if (confirmDeleteId === null) return;
      try {
          await api.deleteProduct(confirmDeleteId);
          toast.success("删除成功");
          loadData();
      } catch (err: any) {
          toast.error(err.message || "删除失败");
          throw err;
      }
  };

  // BOM Handlers
  const addBomRow = () => {
      setBomRows([...bomRows, { material_id: 0, material_name: '', quantity: 1 }]);
  };
  
  const removeBomRow = (index: number) => {
      const newRows = [...bomRows];
      newRows.splice(index, 1);
      setBomRows(newRows);
  };

  const updateBomRow = (index: number, field: keyof BOMItem, value: any) => {
      const newRows = [...bomRows];
      newRows[index] = { ...newRows[index], [field]: value };
      
      // If updating ID, update Name automatically
      if (field === 'material_id') {
          const selected = products.find(p => p.id === Number(value));
          if (selected) newRows[index].material_name = selected.model_name;
      }
      setBomRows(newRows);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const normalizedModelCode = formData.model_code.trim();
    if (!normalizedModelCode) {
        toast.error('请填写型号编码');
        return;
    }
    const modelCodeDuplicate = products.some(p => p.model_code === normalizedModelCode && p.id !== editId);
    if (modelCodeDuplicate) {
        toast.error('型号编码已存在，请更换');
        return;
    }

    const { track_mode, unit, ...baseData } = formData;
    const payload = {
        ...baseData,
        model_code: normalizedModelCode,
        bom: formData.material_attribute === 'FINISHED' ? bomRows.filter(r => r.material_id > 0) : []
    };

    try {
        if (isEditMode && editId) {
            // 管理方式、单位、安全 / 最高库存在“库存设置”中单独保存
            await api.updateProduct(editId, payload);
            toast.success("更新成功");
        } else {
            await api.createProduct({
                ...payload,
                track_mode: formData.material_attribute === 'PART' ? track_mode : 'SERIAL',
                unit: unit.trim() || null,
            });
            toast.success("创建成功");
        }
        setIsModalOpen(false);
        loadData();
    } catch (err) {
        toast.error((err as any)?.message || '操作失败');
    }
  };

  const saveStockSettings = async () => {
    if (!editId) return;
    const safety = numOrNull(stockForm.safety_qty);
    const max = numOrNull(stockForm.max_qty);
    if ((safety != null && !(safety >= 0)) || (max != null && !(max >= 0))) {
        toast.error('安全库存、最高库存不能为负');
        return;
    }
    if (safety != null && max != null && max > 0 && safety > max) {
        toast.error('最高库存不能小于安全库存');
        return;
    }
    setSavingStock(true);
    try {
        await api.updateProductStockSettings(editId, {
            track_mode: stockForm.track_mode,
            unit: stockForm.unit.trim() || null,
            safety_qty: safety,
            max_qty: max,
        });
        toast.success('库存设置已保存');
        loadData();
    } catch (err: any) {
        // 已有库存或单据时后端返回 409：已有库存或单据，不能修改管理方式
        toast.error(err?.message || '保存库存设置失败');
    } finally {
        setSavingStock(false);
    }
  };

  const filteredProducts = products.filter(p => 
      p.model_name.toLowerCase().includes(searchTerm.toLowerCase()) || 
      p.model_code.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="ew-kicker">物料字典</div>
          <h1 className="ew-page-title">物料字典 (Material)</h1>
          <p className="ew-page-subtitle">维护系统所有成品、原材料及 BOM 子件的标准化定义。</p>
        </div>
        <Can perm="product.edit">
          <button
              onClick={openCreate}
              className="ew-btn-primary"
          >
              <Plus size={18} />
              新增物料
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <div className="flex items-center gap-4 border-b p-4" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
            <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ew-text-muted)' }} />
                <input
                    type="text"
                    placeholder="搜索物料名称、SKU编码..."
                    className="ew-input pl-10"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
        </div>

        <table className="ew-table w-full text-sm text-left">
          <thead>
            <tr>
              <th className="px-6 py-4">物料名称</th>
              <th className="px-6 py-4">物料属性</th>
              <th className="px-6 py-4">库存管理</th>
              <th className="px-6 py-4">设备类别</th>
              <th className="px-6 py-4">型号编码 (SKU)</th>
              <th className="px-6 py-4">生产商</th>
              <th className="px-6 py-4 text-right">标准成本</th>
              <th className="px-6 py-4">版本</th>
              <th className="px-6 py-4 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
               <tr><td colSpan={9} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载物料字典...</td></tr>
            ) : filteredProducts.length === 0 ? (
               <tr><td colSpan={9} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">未找到匹配的物料。</td></tr>
            ) : (
              filteredProducts.map((item) => (
                <tr key={item.id}>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${item.material_attribute === 'PART' ? 'ew-pill ew-pill-neutral' : 'ew-pill ew-pill-info'}`}>
                            {item.material_attribute === 'PART' ? <Box size={16} /> : <Layers size={16} />}
                        </div>
                        <span className="font-medium text-[var(--ew-text-primary)]">{item.model_name}</span>
                        {item.bom && item.bom.length > 0 && (
                            <span className="ew-pill ew-pill-warning" title="包含BOM清单">BOM</span>
                        )}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                      {item.material_attribute === 'FINISHED'
                        ? <span className="ew-pill ew-pill-info">成品</span>
                        : <span className="ew-pill ew-pill-neutral">BOM子件</span>
                      }
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                      <div>{TRACK_MODE_LABELS[item.track_mode || 'SERIAL']}{item.unit ? ` · ${item.unit}` : ''}</div>
                      {(item.safety_qty != null || item.max_qty != null) && (
                        <div className="text-xs text-[var(--ew-text-muted)]">
                          安全 {item.safety_qty ?? '—'} / 最高 {item.max_qty ?? '—'}
                        </div>
                      )}
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                      {item.material_attribute === 'PART' ? '—' : canEditProduct ? (
                        <select
                          className="ew-input min-w-[9rem] py-1 text-xs"
                          value={item.device_category ?? ''}
                          title="决定巡查检查项与计划规则"
                          onChange={(e) => void handleDeviceCategory(item, e.target.value)}
                        >
                          <option value="">未设置</option>
                          {(Object.keys(DEVICE_CATEGORY_LABELS) as DeviceCategory[]).map((k) => <option key={k} value={k}>{DEVICE_CATEGORY_LABELS[k]}</option>)}
                        </select>
                      ) : (item.device_category ? DEVICE_CATEGORY_LABELS[item.device_category] : '未设置')}
                  </td>
                  <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)]">{item.model_code}</td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">{item.manufacturer || '-'}</td>
                  <td className="px-6 py-4 text-right text-[var(--ew-text-secondary)] font-mono">
                      {item.standard_price ? `¥${item.standard_price.toLocaleString()}` : '-'}
                  </td>
                  <td className="px-6 py-4 text-[var(--ew-text-secondary)]">
                    <span className="px-2 py-1 bg-[var(--ew-surface-container)] rounded text-xs font-mono">{item.version}</span>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                        <button onClick={() => openEdit(item)} className="ew-btn-secondary px-3 py-2" title="编辑物料">
                            <Edit size={16} />
                        </button>
                        <button onClick={() => handleDelete(item.id)} className="ew-btn-danger px-3 py-2" title="删除物料">
                            <Trash2 size={16} />
                        </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title={isEditMode ? "编辑物料字典" : "新增物料字典"}>
        <form id="productForm" onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">物料名称</label>
                    <input 
                        required
                        type="text" 
                        value={formData.model_name}
                        onChange={e => setFormData({...formData, model_name: e.target.value})}
                        className="ew-input"
                        placeholder="例如：机架式服务器 R740"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">物料属性</label>
                    <EnumSelect 
                        typeCode="MATERIAL_ATTRIBUTE"
                        value={formData.material_attribute}
                        onChange={(val) => setFormData({...formData, material_attribute: val as any})}
                        required
                        className="ew-input"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">型号编码 (SKU) <span className="text-[var(--ew-error)]">*</span></label>
                    <input 
                        required
                        type="text" 
                        value={formData.model_code}
                        onChange={e => setFormData({...formData, model_code: e.target.value})}
                        className="w-full ew-input font-mono"
                        placeholder="例如：SRV-R760"
                        title="请手工输入，需保持唯一"
                        autoComplete="off"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">标准成本/单价 (元)</label>
                    <input 
                        type="number" 
                        min="0"
                        value={formData.standard_price}
                        onChange={e => setFormData({...formData, standard_price: Number(e.target.value)})}
                        className="ew-input"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">版本号</label>
                    <input 
                        type="text" 
                        value={formData.version}
                        onChange={e => setFormData({...formData, version: e.target.value})}
                        className="ew-input"
                        placeholder="v1.0"
                    />
                </div>
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">生产商</label>
                    <select
                        value={formData.manufacturer}
                        onChange={e => setFormData({...formData, manufacturer: e.target.value})}
                        className="ew-input"
                    >
                        <option value="">未选择</option>
                        {showUnknownManufacturer && (
                            <option value={formData.manufacturer}>{formData.manufacturer}（已不在合作伙伴生产商列表）</option>
                        )}
                        {manufacturerCompanies.map(c => (
                            <option key={c.id} value={c.name}>{c.name}</option>
                        ))}
                    </select>
                </div>
                {!isEditMode && (
                  <>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">管理方式</label>
                        <select
                            className="ew-input"
                            value={formData.material_attribute === 'PART' ? formData.track_mode : 'SERIAL'}
                            onChange={e => setFormData({...formData, track_mode: e.target.value as TrackMode})}
                        >
                            <option value="SERIAL">序列号（逐台扫码）</option>
                            <option value="QUANTITY" disabled={formData.material_attribute !== 'PART'}>数量（只记数量）{formData.material_attribute !== 'PART' ? '——成品只能按序列号' : ''}</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">单位</label>
                        <input
                            type="text"
                            value={formData.unit}
                            onChange={e => setFormData({...formData, unit: e.target.value})}
                            className="ew-input"
                            placeholder="如 台、个、米、卷"
                        />
                    </div>
                  </>
                )}
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">规格摘要</label>
                    <input 
                        type="text" 
                        value={formData.specs}
                        onChange={e => setFormData({...formData, specs: e.target.value})}
                        className="ew-input"
                        placeholder="简要配置信息..."
                    />
                </div>
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">详细描述</label>
                    <textarea 
                        rows={2}
                        value={formData.description}
                        onChange={e => setFormData({...formData, description: e.target.value})}
                        className="ew-input"
                        placeholder="更多产品细节描述..."
                    />
                </div>
            </div>
            
            {/* BOM Configuration Section - Only for FINISHED products */}
            {formData.material_attribute === 'FINISHED' && (
                <div className="border-t border-[var(--ew-outline-soft)] pt-4 mt-2">
                    <div className="flex justify-between items-center mb-2">
                        <label className="block text-sm font-bold text-[var(--ew-text-primary)]">BOM 结构 (子件清单)</label>
                        <button 
                            type="button" 
                            onClick={addBomRow}
                            className="text-xs flex items-center gap-1 text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] px-2 py-1 rounded"
                        >
                            <Plus size={12}/> 添加子件
                        </button>
                    </div>
                    
                    {bomRows.length === 0 ? (
                        <div className="text-center py-4 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-[var(--ew-text-muted)] text-xs">
                            暂无关联子件，请点击右上角添加。
                        </div>
                    ) : (
                        <div className="space-y-2 bg-[var(--ew-surface-low)] p-2 rounded-lg border border-[var(--ew-outline-soft)] max-h-40 overflow-y-auto">
                            {bomRows.map((row, idx) => (
                                <div key={idx} className="flex gap-2 items-center">
                                    <div className="flex-1">
                                        <select 
                                            className="w-full text-xs px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded outline-none bg-[var(--ew-surface)] text-[var(--ew-text-primary)]"
                                            value={row.material_id}
                                            onChange={(e) => updateBomRow(idx, 'material_id', Number(e.target.value))}
                                        >
                                            <option value={0} disabled>选择物料...</option>
                                            {products
                                                .filter(p => p.id !== editId && p.material_attribute === 'PART') // Cannot select self, prefer Parts
                                                .map(p => (
                                                <option key={p.id} value={p.id}>{p.model_name} ({p.model_code})</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="w-20">
                                        <input 
                                            type="number" 
                                            min="1"
                                            className="w-full text-xs px-2 py-1.5 border border-[var(--ew-outline-soft)] rounded outline-none text-center bg-[var(--ew-surface)] text-[var(--ew-text-primary)]"
                                            placeholder="数量"
                                            value={row.quantity}
                                            onChange={(e) => updateBomRow(idx, 'quantity', Number(e.target.value))}
                                        />
                                    </div>
                                    <button 
                                        type="button"
                                        onClick={() => removeBomRow(idx)}
                                        className="text-[var(--ew-text-muted)] hover:text-[var(--ew-error)] p-1"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

        </form>
        {isEditMode && editId && (
            <div className="mt-4 border-t border-[var(--ew-outline-soft)] pt-4 space-y-3">
                <div className="flex items-center justify-between">
                    <label className="block text-sm font-bold text-[var(--ew-text-primary)]">库存设置</label>
                    <span className="text-xs text-[var(--ew-text-muted)]">单独保存；安全 / 最高库存按总仓 + 现场备件仓合计</span>
                </div>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">管理方式</label>
                        <select
                            className="ew-input"
                            value={stockForm.track_mode}
                            disabled={!canEditProduct}
                            onChange={e => setStockForm({...stockForm, track_mode: e.target.value as TrackMode})}
                        >
                            <option value="SERIAL">序列号</option>
                            <option value="QUANTITY" disabled={(editingProduct?.material_attribute || 'FINISHED') !== 'PART'}>数量</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">单位</label>
                        <input type="text" className="ew-input" value={stockForm.unit} disabled={!canEditProduct} onChange={e => setStockForm({...stockForm, unit: e.target.value})} placeholder="台 / 个" />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">安全库存</label>
                        <input type="number" min="0" step="any" className="ew-input" value={stockForm.safety_qty} disabled={!canEditProduct} onChange={e => setStockForm({...stockForm, safety_qty: e.target.value})} placeholder="不设" />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">最高库存</label>
                        <input type="number" min="0" step="any" className="ew-input" value={stockForm.max_qty} disabled={!canEditProduct} onChange={e => setStockForm({...stockForm, max_qty: e.target.value})} placeholder="不设" />
                    </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-[var(--ew-text-muted)]">
                        成品只能按序列号管理；已有库存或单据的物料不能修改管理方式。低于安全库存时每天 8:00 提醒库管。
                    </span>
                    {canEditProduct && (
                        <button type="button" className="ew-btn-outline whitespace-nowrap" onClick={() => void saveStockSettings()} disabled={savingStock}>
                            {savingStock ? '保存中…' : '保存库存设置'}
                        </button>
                    )}
                </div>
            </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
             <button type="button" onClick={() => setIsModalOpen(false)} className="ew-btn-outline">取消</button>
             <button type="submit" form="productForm" className="ew-btn-primary">保存</button>
        </div>
      </Modal>
      <ConfirmDialog
        isOpen={confirmDeleteId !== null}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={confirmDelete}
        title="删除物料字典"
        message="删除后将无法恢复，确定继续吗？"
        confirmText="确认删除"
        isDestructive
      />
    </div>
  );
};
