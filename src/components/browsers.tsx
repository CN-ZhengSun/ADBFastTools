import React, { useState, useEffect } from 'react';
import { Folder, File as FileIcon, X, ArrowUp, Search, Package, RefreshCw } from 'lucide-react';
import { Button } from './ui/controls';
import { ExecuteCommandFn } from '../types/adb';

type PackageBrowserProps = {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (pkg: string) => void;
  executeCommand: ExecuteCommandFn;
  cacheKey?: string;
};

type DeviceFileBrowserProps = {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  executeCommand: ExecuteCommandFn;
  initialPath?: string;
  selectMode?: 'file' | 'directory' | 'both';
};

export function PackageBrowser({ isOpen, onClose, onSelect, executeCommand, cacheKey = 'default' }: PackageBrowserProps) {
  const [packages, setPackages] = useState<{name: string, type: string}[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('third');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (isOpen) {
      loadPackages();
    }
  }, [isOpen, cacheKey]);

  const loadPackages = async () => {
    setLoading(true);
    try {
      const res3 = await executeCommand('shell pm list packages -3', undefined, true);
      const resSys = await executeCommand('shell pm list packages -s', undefined, true);
      const parse = (stdout: string, type: string) => (stdout || '').split('\n').map((l: string) => l.trim()).filter((l: string) => l.startsWith('package:')).map((l: string) => ({ name: l.replace('package:', ''), type }));
      setPackages([...parse(res3.stdout, 'third'), ...parse(resSys.stdout, 'system')].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (e) {
      console.error('加载应用包失败', e);
    } finally {
      setLoading(false);
    }
  };

  const filteredPackages = packages.filter((p) => {
    if (filter !== 'all' && p.type !== filter) return false;
    if (search && !p.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-lg flex flex-col shadow-2xl overflow-hidden max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-zinc-800 bg-zinc-900/50">
          <h3 className="font-medium text-zinc-200">选择应用包</h3>
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-200"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-3 border-b border-zinc-800 flex flex-col gap-3 bg-zinc-950">
          <div className="flex gap-2">
            <button onClick={() => setFilter('third')} className={`flex-1 py-1.5 text-sm rounded-md transition-colors ${filter === 'third' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-400 border border-zinc-700 hover:bg-zinc-700'}`}>第三方应用</button>
            <button onClick={() => setFilter('system')} className={`flex-1 py-1.5 text-sm rounded-md transition-colors ${filter === 'system' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-400 border border-zinc-700 hover:bg-zinc-700'}`}>系统应用</button>
            <button onClick={() => setFilter('all')} className={`flex-1 py-1.5 text-sm rounded-md transition-colors ${filter === 'all' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-400 border border-zinc-700 hover:bg-zinc-700'}`}>全部</button>
          </div>
          <div className="flex gap-2 items-center bg-zinc-900 border border-zinc-800 rounded px-2 py-1.5 focus-within:border-emerald-500/50">
            <Search className="w-4 h-4 text-zinc-500" />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索包名..." className="flex-1 bg-transparent text-zinc-200 text-sm focus:outline-none" />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2 min-h-[300px]">
          {loading ? (
            <div className="flex items-center justify-center h-full text-zinc-500"><RefreshCw className="w-6 h-6 animate-spin" /></div>
          ) : filteredPackages.length === 0 ? (
            <div className="flex items-center justify-center h-full text-zinc-500 text-sm">未找到应用包</div>
          ) : (
            <div className="space-y-1">
              {filteredPackages.map((item, idx) => (
                <div key={idx} onClick={() => onSelect(item.name)} className="flex items-center gap-3 px-3 py-2 hover:bg-zinc-800 rounded-lg cursor-pointer transition-colors group">
                  <Package className={`w-4 h-4 ${item.type === 'system' ? 'text-blue-400' : 'text-emerald-500'}`} />
                  <span className="text-sm text-zinc-300 group-hover:text-zinc-100 truncate select-none">{item.name}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function DeviceFileBrowser({
  isOpen,
  onClose,
  onSelect,
  executeCommand,
  initialPath = '/sdcard/',
  selectMode = 'file',
}: DeviceFileBrowserProps) {
  const [currentPath, setCurrentPath] = useState(initialPath);
  const [items, setItems] = useState<{name: string, isDir: boolean}[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) setCurrentPath(initialPath);
  }, [isOpen, initialPath]);

  useEffect(() => {
    if (isOpen) loadDirectory(currentPath);
  }, [isOpen, currentPath]);

  const loadDirectory = async (path: string) => {
    setLoading(true);
    setError('');
    try {
      const normalizedPath = path.endsWith('/') ? path : path + '/';
      const res = await executeCommand(`shell ls -1pa "${normalizedPath}"`, undefined, true);
      if (res.stderr && res.stderr.includes('权限不足')) {
        setError('权限不足');
        setItems([]);
        return;
      }
      const lines = (res.stdout || '').split('\n').map((l: string) => l.trim()).filter(Boolean);
      const parsedItems = lines.filter((line: string) => line !== './' && line !== '../').map((line: string) => {
        const isDir = line.endsWith('/');
        const name = isDir ? line.slice(0, -1) : line;
        return { name, isDir };
      }).sort((a: any, b: any) => {
        if (a.isDir === b.isDir) return a.name.localeCompare(b.name);
        return a.isDir ? -1 : 1;
      });
      setItems(parsedItems);
      setCurrentPath(normalizedPath);
    } catch (err: any) {
      setError(err.message || '目录加载失败');
    } finally {
      setLoading(false);
    }
  };

  const handleNavigateUp = () => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    setCurrentPath('/' + parts.join('/') + (parts.length > 0 ? '/' : ''));
  };

  const normalizeSelectedDirectory = (path: string) => (path.endsWith('/') ? path : `${path}/`);
  const canSelectDirectory = selectMode === 'directory' || selectMode === 'both';
  const canSelectFile = selectMode === 'file' || selectMode === 'both';
  const title = canSelectDirectory && !canSelectFile ? '选择设备目录' : '选择设备文件';

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-w-lg flex flex-col shadow-2xl overflow-hidden max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-zinc-800 bg-zinc-900/50">
          <h3 className="font-medium text-zinc-200">{title}</h3>
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-200"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-3 border-b border-zinc-800 flex items-center gap-2 bg-zinc-950">
          <button onClick={handleNavigateUp} disabled={currentPath === '/'} className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 rounded disabled:opacity-50"><ArrowUp className="w-4 h-4" /></button>
          <input type="text" value={currentPath} onChange={(e) => setCurrentPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && loadDirectory(currentPath)} className="flex-1 bg-zinc-900 border border-zinc-800 text-zinc-200 text-sm rounded px-2 py-1.5 focus:outline-none focus:border-emerald-500/50" />
          <Button onClick={() => loadDirectory(currentPath)} className="px-3 py-1.5">刷新</Button>
        </div>
        <div className="flex-1 overflow-y-auto p-2 min-h-[300px]">
          {loading ? (
            <div className="flex items-center justify-center h-full text-zinc-500"><RefreshCw className="w-6 h-6 animate-spin" /></div>
          ) : error ? (
            <div className="flex items-center justify-center h-full text-red-400 text-sm">{error}</div>
          ) : items.length === 0 ? (
            <div className="flex items-center justify-center h-full text-zinc-500 text-sm">空目录</div>
          ) : (
            <div className="space-y-1">
              {items.map((item, idx) => (
                <div
                  key={idx}
                  onClick={() => {
                    if (item.isDir) {
                      setCurrentPath(currentPath + item.name + '/');
                    } else if (canSelectFile) {
                      onSelect(currentPath + item.name);
                    }
                  }}
                  className="flex items-center gap-3 px-3 py-2 hover:bg-zinc-800 rounded-lg cursor-pointer transition-colors group"
                >
                  {item.isDir ? <Folder className="w-4 h-4 text-emerald-500" /> : <FileIcon className="w-4 h-4 text-zinc-400" />}
                  <span className="text-sm text-zinc-300 group-hover:text-zinc-100 truncate select-none">{item.name}</span>
                  {item.isDir && canSelectDirectory && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(normalizeSelectedDirectory(currentPath + item.name));
                      }}
                      className="ml-auto text-xs px-2 py-1 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
                    >
                      选择
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        {canSelectDirectory && (
          <div className="p-3 border-t border-zinc-800 bg-zinc-950 flex justify-end gap-2">
            <Button onClick={() => onSelect(normalizeSelectedDirectory(currentPath))} variant="primary">
              选择当前目录
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}


