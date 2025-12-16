
import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { EnumItem } from '../types';

interface EnumSelectProps {
    typeCode: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    required?: boolean;
    disabled?: boolean;
    className?: string;
}

export const EnumSelect: React.FC<EnumSelectProps> = ({ 
    typeCode, value, onChange, placeholder = "请选择...", required = false, disabled = false, className 
}) => {
    const [items, setItems] = useState<EnumItem[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let isMounted = true;
        setLoading(true);
        
        api.getEnums().then(allEnums => {
            if (isMounted) {
                const type = allEnums.find(e => e.code === typeCode);
                if (type) setItems(type.items);
                setLoading(false);
            }
        }).catch(() => {
            if (isMounted) setLoading(false);
        });

        return () => { isMounted = false; };
    }, [typeCode]);

    return (
        <select 
            value={loading ? "" : value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled || loading}
            required={required}
            className={className || "w-full px-3 py-2 border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-slate-900"}
        >
            <option value="" disabled>{loading ? "加载中..." : placeholder}</option>
            {items.map(item => (
                <option key={item.id} value={item.id}>
                    {item.label}
                </option>
            ))}
        </select>
    );
};
