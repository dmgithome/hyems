


import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { ProductModel, BOMItem, Company } from '../types';
import { Search, Plus, List, Trash2, Edit, Layers, Box } from 'lucide-react';
import { Modal } from './Modal';
import { EnumSelect } from './EnumSelect';
import { toast } from 'sonner';

export const ProductList: React.FC = () => {
  const [products, setProducts] = useState<ProductModel[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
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

  const handleDelete = async (id: number) => {
      if(window.confirm("确定要删除该物料字典吗？")) {
          try {
              await api.deleteProduct(id);
              toast.success("删除成功");
              loadData();
          } catch (err: any) {
              toast.error(err.message || "删除失败");
          }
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
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">物料字典 (Material)</h1>
          <p className="text-slate-500">维护系统所有成品、原材料及BOM子件的标准化定义。</p>
        </div>
        <button 
            onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors shadow-sm"
        >
            <Plus size={18} />
            新增物料
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center gap-4">
            <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <input 
                    type="text" 
                    placeholder="搜索物料名称、SKU编码..." 
                    className="w-full pl-10 pr-4 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                />
            </div>
        </div>

        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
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
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-slate-400">加载物料字典...</td></tr>
            ) : filteredProducts.length === 0 ? (
               <tr><td colSpan={7} className="px-6 py-8 text-center text-slate-400">未找到匹配的物料。</td></tr>
            ) : (
              filteredProducts.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${item.material_attribute === 'PART' ? 'bg-slate-100 text-slate-500' : 'bg-blue-100 text-blue-600'}`}>
                            {item.material_attribute === 'PART' ? <Box size={16} /> : <Layers size={16} />}
                        </div>
                        <span className="font-medium text-slate-900">{item.model_name}</span>
                        {item.bom && item.bom.length > 0 && (
                            <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded border border-orange-200" title="包含BOM清单">BOM</span>
                        )}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                      {item.material_attribute === 'FINISHED' 
                        ? <span className="text-blue-700 bg-blue-50 px-2 py-1 rounded text-xs">成品</span> 
                        : <span className="text-slate-700 bg-slate-100 px-2 py-1 rounded text-xs">BOM子件</span>
                      }
                  </td>
                  <td className="px-6 py-4 font-mono text-slate-600">{item.model_code}</td>
                  <td className="px-6 py-4 text-slate-700">{item.manufacturer || '-'}</td>
                  <td className="px-6 py-4 text-right text-slate-700 font-mono">
                      {item.standard_price ? `¥${item.standard_price.toLocaleString()}` : '-'}
                  </td>
                  <td className="px-6 py-4 text-slate-600">
                    <span className="px-2 py-1 bg-slate-100 rounded text-xs font-mono">{item.version}</span>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                        <button onClick={() => openEdit(item)} className="p-1.5 text-blue-600 hover:bg-blue-50 rounded" title="编辑物料">
                            <Edit size={16} />
                        </button>
                        <button onClick={() => handleDelete(item.id)} className="p-1.5 text-red-600 hover:bg-red-50 rounded" title="删除物料">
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
                    <label className="block text-sm font-medium text-slate-700 mb-1">物料名称</label>
                    <input 
                        required
                        type="text" 
                        value={formData.model_name}
                        onChange={e => setFormData({...formData, model_name: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                        placeholder="例如：机架式服务器 R740"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">物料属性</label>
                    <EnumSelect 
                        typeCode="MATERIAL_ATTRIBUTE"
                        value={formData.material_attribute}
                        onChange={(val) => setFormData({...formData, material_attribute: val as any})}
                        required
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-slate-900"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">型号编码 (SKU)</label>
                    <input 
                        required
                        type="text" 
                        value={formData.model_code}
                        onChange={e => setFormData({...formData, model_code: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none font-mono focus:ring-2 focus:ring-blue-500 bg-white text-slate-900"
                        placeholder="例如：SRV-R760"
                        title="请手工输入，需保持唯一"
                        autoComplete="off"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">标准成本/单价 (元)</label>
                    <input 
                        type="number" 
                        min="0"
                        value={formData.standard_price}
                        onChange={e => setFormData({...formData, standard_price: Number(e.target.value)})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">版本号</label>
                    <input 
                        type="text" 
                        value={formData.version}
                        onChange={e => setFormData({...formData, version: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                        placeholder="v1.0"
                    />
                </div>
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-slate-700 mb-1">生产商</label>
                    <select
                        value={formData.manufacturer}
                        onChange={e => setFormData({...formData, manufacturer: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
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
                    <label className="block text-sm font-medium text-slate-700 mb-1">规格摘要</label>
                    <input 
                        type="text" 
                        value={formData.specs}
                        onChange={e => setFormData({...formData, specs: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                        placeholder="简要配置信息..."
                    />
                </div>
                <div className="col-span-2">
                    <label className="block text-sm font-medium text-slate-700 mb-1">详细描述</label>
                    <textarea 
                        rows={2}
                        value={formData.description}
                        onChange={e => setFormData({...formData, description: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
                        placeholder="更多产品细节描述..."
                    />
                </div>
            </div>
            
            {/* BOM Configuration Section - Only for FINISHED products */}
            {formData.material_attribute === 'FINISHED' && (
                <div className="border-t border-slate-200 pt-4 mt-2">
                    <div className="flex justify-between items-center mb-2">
                        <label className="block text-sm font-bold text-slate-800">BOM 结构 (子件清单)</label>
                        <button 
                            type="button" 
                            onClick={addBomRow}
                            className="text-xs flex items-center gap-1 text-blue-600 hover:bg-blue-50 px-2 py-1 rounded"
                        >
                            <Plus size={12}/> 添加子件
                        </button>
                    </div>
                    
                    {bomRows.length === 0 ? (
                        <div className="text-center py-4 bg-slate-50 border border-slate-100 rounded-lg text-slate-400 text-xs">
                            暂无关联子件，请点击右上角添加。
                        </div>
                    ) : (
                        <div className="space-y-2 bg-slate-50 p-2 rounded-lg border border-slate-200 max-h-40 overflow-y-auto">
                            {bomRows.map((row, idx) => (
                                <div key={idx} className="flex gap-2 items-center">
                                    <div className="flex-1">
                                        <select 
                                            className="w-full text-xs px-2 py-1.5 border border-slate-300 rounded outline-none bg-white text-slate-900"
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
                                            className="w-full text-xs px-2 py-1.5 border border-slate-300 rounded outline-none text-center bg-white text-slate-900"
                                            placeholder="数量"
                                            value={row.quantity}
                                            onChange={(e) => updateBomRow(idx, 'quantity', Number(e.target.value))}
                                        />
                                    </div>
                                    <button 
                                        type="button"
                                        onClick={() => removeBomRow(idx)}
                                        className="text-slate-400 hover:text-red-500 p-1"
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
             <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm">取消</button>
             <button type="submit" form="productForm" className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium text-sm hover:bg-blue-700">保存</button>
        </div>
      </Modal>
    </div>
  );
};
