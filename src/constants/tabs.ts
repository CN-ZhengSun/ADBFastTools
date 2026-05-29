import { Smartphone, FolderSync, LayoutGrid, Bug, Wrench, Bot, Settings2 } from 'lucide-react';

export const MAIN_TABS = [
  { id: 'utils', name: '实用工具', icon: Wrench },
  { id: 'app', name: '应用控制', icon: LayoutGrid },
  { id: 'device', name: '设备管理', icon: Smartphone },
  { id: 'file', name: '文件传输', icon: FolderSync },
  { id: 'debug', name: '系统调试', icon: Bug },
  { id: 'model', name: '模型管理', icon: Settings2 },
  { id: 'monkey', name: 'Monkey 测试', icon: Bot },
] as const;

export type MainTabId = (typeof MAIN_TABS)[number]['id'];
