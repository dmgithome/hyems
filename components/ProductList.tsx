


import React, { useEffect, useState } from 'react';
import { Can } from './Can';
import { api } from '../services/api';
import { ProductModel, BOMItem, Company } from '../types';
import { Search, Plus, List, Trash2, Edit, Layers, Box } from 'lucide-react';
import { Modal } from './Modal';
import { EnumSelect } from './EnumSelect';
import { ConfirmDialog } from './ConfirmDialog';
import { toast } from 'sonner';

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

  const [formData, setFormData] = useState({
    model_name: '',
    model_code: '',
    version: '',
    manufacturer: '',
    specs: '',
    description: '',
    standard_price: 0,
    material_attribute: 'FINISHED' as 'FINISHED' | 'PART'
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

  const manufacturerCompanies = companies.filter(c => c.type_code === 'MANUFACTURER');
  const manufacturerNameSet = new Set(manufacturerCompanies.map(c => c.name));
  const showUnknownManufacturer = Boolean(formData.manufacturer) && !manufacturerNameSet.has(formData.manufacturer);

  const openCreate = () => {
      setFormData({ 
          model_name: '', model_code: '', version: '', manufacturer: '', specs: '', description: '',
          material_attribute: 'FINISHED', standard_price: 0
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
          standard_price: product.standard_price || 0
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

    const payload = {
        ...formData,
        model_code: normalizedModelCode,
        bom: formData.material_attribute === 'FINISHED' ? bomRows.filter(r => r.material_id > 0) : []
    };

    try {
        if (isEditMode && editId) {
            await api.updateProduct(editId, payload);
            toast.success("更新成功");
        } else {
            await api.createProduct(payload);
            toast.success("创建成功");
        }
        setIsModalOpen(false);
        loadData();
    } catch (err) {
        toast.error((err as any)?.message || '操作失败');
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
          <div className="ew-kicker">material dictionary</div>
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
              <th className="px-6 py-4">型号编码 (SKU)</th>
              <th className="px-6 py-4">生产商</th>
              <th className="px-6 py-4 text-right">标准成本</th>
              <th className="px-6 py-4">版本</th>
              <th className="px-6 py-4 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">加载物料字典...</td></tr>
            ) : filteredProducts.length === 0 ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-[var(--ew-text-muted)]">未找到匹配的物料。</td></tr>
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
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">型号编码 (SKU)</label>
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
