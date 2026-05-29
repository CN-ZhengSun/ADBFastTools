import React, { useState } from 'react';
import { RefreshCw, Folder } from 'lucide-react';
import { pickLocalPath } from '../../services/adbApi';

type ButtonVariant = 'default' | 'primary' | 'danger';

type ButtonProps = {
  children: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  variant?: ButtonVariant;
  className?: string;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
};

type InputProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
};

type PathInputProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'file' | 'directory';
};

export function Button({
  children,
  onClick,
  variant = 'default',
  className = '',
  disabled = false,
  type = 'button',
}: ButtonProps) {
  const baseStyle = "px-4 py-2 rounded-lg font-medium text-sm transition-all active:scale-[0.98]";
  const variants = {
    default: "bg-zinc-800 text-zinc-200 hover:bg-zinc-700 border border-zinc-700",
    primary: "bg-emerald-600 text-white hover:bg-emerald-500 shadow-lg shadow-emerald-900/20",
    danger: "bg-red-500/10 text-red-400 hover:bg-red-500/20 border border-red-500/20",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${baseStyle} ${variants[variant]} ${className} ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
    >
      {children}
    </button>
  );
}

export function Input({ label, value, onChange, placeholder, type = "text" }: InputProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-zinc-400">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
      />
    </div>
  );
}

export function PathInput({ label, value, onChange, placeholder, type = 'file' }: PathInputProps) {
  const [loading, setLoading] = useState(false);

  const handleBrowse = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const res = await pickLocalPath(type);
      const text = await res.text();
      try {
        const data = JSON.parse(text);
        if (res.ok) {
          if (data.path) {
            onChange(data.path);
          }
        } else {
          alert("打开选择器失败。\n\n" + (data.error || text));
        }
      } catch {
        alert("无法解析选择器响应，请重启本地服务并重新执行 npm run dev。");
        console.error("无效的 JSON 响应:", text);
      }
    } catch (e) {
      alert('请求失败，请检查本地服务是否运行。');
      console.error('选择路径失败:', e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-zinc-400">{label}</label>
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
        />
        <Button onClick={handleBrowse} disabled={loading} className="shrink-0 px-3">
          {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Folder className="w-4 h-4" />}
        </Button>
      </div>
    </div>
  );
}
