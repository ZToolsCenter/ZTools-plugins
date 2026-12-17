import React, { useRef, useState } from 'react';
import { TaskColorMode, WorkspaceConfig } from '../types';
import { COLOR_SCHEMES } from '../constants/colorSchemes';
import { useFocusTrap } from '../hooks/useFocusTrap';
import './WorkspaceSettings.css';

interface WorkspaceSettingsProps {
  configs: WorkspaceConfig[];
  onUpdate: (configs: WorkspaceConfig[]) => void;
  layoutMode: 'split' | 'pool-only';
  onChangeLayoutMode: (mode: 'split' | 'pool-only') => void;
  colorMode: TaskColorMode;
  onChangeColorMode: (mode: TaskColorMode) => void;
  onClose: () => void;
}

export function WorkspaceSettings({ configs, onUpdate, layoutMode, onChangeLayoutMode, colorMode, onChangeColorMode, onClose }: WorkspaceSettingsProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, { active: true, onClose });
  const [editingConfig, setEditingConfig] = useState<WorkspaceConfig | null>(null);
  const [newName, setNewName] = useState('');
  const [selectedScheme, setSelectedScheme] = useState('teal');

  const handleAdd = () => {
    if (configs.length >= 5) {
      alert('最多支持5个组');
      return;
    }
    const newConfig: WorkspaceConfig = {
      id: `workspace-${Date.now()}`,
      name: '新组',
      colorScheme: 'teal',
      order: configs.length
    };
    onUpdate([...configs, newConfig]);
  };

  const handleDelete = (id: string) => {
    if (configs.length <= 1) {
      alert('至少保留一个组');
      return;
    }
    onUpdate(configs.filter(c => c.id !== id));
  };

  const handleEdit = (config: WorkspaceConfig) => {
    setEditingConfig(config);
    setNewName(config.name);
    setSelectedScheme(config.colorScheme);
  };

  const handleSaveEdit = () => {
    if (!editingConfig) return;
    onUpdate(configs.map(c =>
      c.id === editingConfig.id
        ? { ...c, name: newName, colorScheme: selectedScheme }
        : c
    ));
    setEditingConfig(null);
  };

  const getSchemeColor = (schemeId: string) => {
    const scheme = COLOR_SCHEMES.find(s => s.id === schemeId);
    return scheme?.primary || '#0F766E';
  };

  return (
    <div className="workspace-settings-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="workspace-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-settings-title"
        onClick={e => e.stopPropagation()}
      >
        <div className="settings-header">
          <h2 id="workspace-settings-title">工作空间设置</h2>
          <button type="button" className="close-btn" onClick={onClose} aria-label="关闭设置">×</button>
        </div>

        {editingConfig ? (
          <div className="edit-form">
            <h3>编辑组</h3>
            <div className="form-group">
              <label htmlFor="workspace-name-input">名称</label>
              <input
                id="workspace-name-input"
                type="text"
                className="app-input"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                placeholder="输入组名称"
              />
            </div>
            <div className="form-group">
              <label>配色方案</label>
              <div className="color-scheme-grid">
                {COLOR_SCHEMES.map(scheme => (
                  <button
                    key={scheme.id}
                    type="button"
                    className={`scheme-option ${selectedScheme === scheme.id ? 'selected' : ''}`}
                    aria-pressed={selectedScheme === scheme.id}
                    onClick={() => setSelectedScheme(scheme.id)}
                  >
                    <span className="scheme-color" style={{ backgroundColor: scheme.primary }}></span>
                    <span className="scheme-name">{scheme.name}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="cancel-btn" onClick={() => setEditingConfig(null)}>取消</button>
              <button type="button" className="save-btn" onClick={handleSaveEdit}>保存</button>
            </div>
          </div>
        ) : (
          <>
            <div className="workspace-list">
              {configs.map(config => (
                <div key={config.id} className="workspace-item">
                  <span className="workspace-color" style={{ backgroundColor: getSchemeColor(config.colorScheme) }}></span>
                  <span className="workspace-name">{config.name}</span>
                  <button type="button" className="edit-btn" onClick={() => handleEdit(config)}>编辑</button>
                  <button type="button" className="delete-btn" onClick={() => handleDelete(config.id)}>删除</button>
                </div>
              ))}
            </div>
            <button type="button" className="add-btn" onClick={handleAdd} disabled={configs.length >= 5}>
              + 添加新组
            </button>

            <div className="settings-divider"></div>

            <div className="layout-section">
              <h3>布局模式</h3>
              <div className="layout-options">
                <button
                  type="button"
                  className={`layout-option ${layoutMode === 'split' ? 'active' : ''}`}
                  aria-pressed={layoutMode === 'split'}
                  onClick={() => onChangeLayoutMode('split')}
                >
                  <span className="layout-icon">
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <rect x="1" y="3" width="12" height="14" rx="2" stroke="currentColor" strokeWidth="1.5"/>
                      <rect x="15" y="3" width="4" height="14" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                    </svg>
                  </span>
                  <span className="layout-label">日历 + 待办</span>
                </button>
                <button
                  type="button"
                  className={`layout-option ${layoutMode === 'pool-only' ? 'active' : ''}`}
                  aria-pressed={layoutMode === 'pool-only'}
                  onClick={() => onChangeLayoutMode('pool-only')}
                >
                  <span className="layout-icon">
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <rect x="2" y="3" width="16" height="14" rx="2" stroke="currentColor" strokeWidth="1.5"/>
                    </svg>
                  </span>
                  <span className="layout-label">仅待办池</span>
                </button>
              </div>
            </div>

            <div className="layout-section">
              <h3>任务颜色</h3>
              <div className="layout-options">
                <button
                  type="button"
                  className={`layout-option ${colorMode === 'status' ? 'active' : ''}`}
                  aria-pressed={colorMode === 'status'}
                  onClick={() => onChangeColorMode('status')}
                  title="按完成状态取色：一眼看出哪些任务还没完成"
                >
                  <span className="layout-icon">
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <rect x="2" y="4" width="3" height="12" rx="1.5" fill="#0F766E" />
                      <rect x="8.5" y="4" width="3" height="12" rx="1.5" fill="#DC2626" />
                      <rect x="15" y="4" width="3" height="12" rx="1.5" fill="#A8A29E" />
                    </svg>
                  </span>
                  <span className="layout-label">按完成状态</span>
                </button>
                <button
                  type="button"
                  className={`layout-option ${colorMode === 'random' ? 'active' : ''}`}
                  aria-pressed={colorMode === 'random'}
                  onClick={() => onChangeColorMode('random')}
                  title="按任务取色：用不同颜色区分多任务，方便总览"
                >
                  <span className="layout-icon">
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <circle cx="6" cy="6" r="3" fill="#7DD3FC" />
                      <circle cx="14" cy="6" r="3" fill="#C4B5FD" />
                      <circle cx="6" cy="14" r="3" fill="#86EFAC" />
                      <circle cx="14" cy="14" r="3" fill="#FDBA74" />
                    </svg>
                  </span>
                  <span className="layout-label">按任务配色</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
