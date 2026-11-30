import React from 'react';
import {
  Columns3,
  Film,
  FolderKanban,
  Moon,
  Monitor,
  Settings,
  Sparkles,
  Sun,
  Wand2
} from 'lucide-react';
import { WORKSPACE_MODULES, type WorkspaceModule } from '@shared/types';
import { runStudioAction, useStudioStore } from '../store/useStudioStore';

function renderModuleIcon(module: WorkspaceModule, active: boolean): React.ReactNode {
  const props = { size: 19, strokeWidth: active ? 2.2 : 1.8 };
  switch (module) {
    case 'montage':
      return <Sparkles {...props} />;
    case 'effects':
      return <Wand2 {...props} />;
    case 'stitch':
      return <Columns3 {...props} />;
    case 'mediaLibrary':
      return <Film {...props} />;
    case 'projects':
      return <FolderKanban {...props} />;
  }
}

export const LeftRail: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const activeModule = useStudioStore((s) => s.activeModule);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);
  const openSettings = useStudioStore((s) => s.openSettings);

  const projects = snapshot?.library.projects ?? [];
  // Exclude archived projects from active error red dot (BUG-044)
  const hasFailedProject = projects.some((p) => !p.archived && Boolean(p.lastError));
  const hasActiveQueue = (snapshot?.taskQueue.length ?? 0) > 0;
  const appearance = snapshot?.displaySettings.appearance ?? '黑夜模式';

  return (
    <aside
      style={{
        width: 68,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 6px',
        background: 'var(--surface)',
        borderRight: '1px solid var(--border)'
      }}
    >
      {/* Top 5 Workspace Modules in exact parity order */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        {WORKSPACE_MODULES.map((item) => {
          const isActive = activeModule === item.id;
          const showBadge =
            item.id === 'projects' && (hasFailedProject || (hasActiveQueue && !isActive));

          return (
            <button
              key={item.id}
              onClick={() => setActiveModule(item.id)}
              style={{
                position: 'relative',
                width: '100%',
                padding: '9px 4px',
                borderRadius: 9,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                background: isActive
                  ? 'color-mix(in srgb, var(--accent) 15%, transparent)'
                  : 'transparent',
                color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                border: isActive
                  ? '1px solid color-mix(in srgb, var(--accent) 32%, transparent)'
                  : '1px solid transparent',
                transition: 'all 0.14s ease'
              }}
            >
              {renderModuleIcon(item.id, isActive)}
              <span style={{ fontSize: 10.5, fontWeight: isActive ? 700 : 500 }}>
                {item.label}
              </span>

              {showBadge && (
                <span
                  style={{
                    position: 'absolute',
                    top: 6,
                    right: 10,
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: hasFailedProject ? 'var(--warning)' : 'var(--processing)',
                    boxShadow: '0 0 0 2px var(--surface)'
                  }}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Theme Quick Switch & Settings */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        <button
          onClick={() => void runStudioAction(() => window.dramacut.toggleQuickAppearance())}
          title={`当前外观：${appearance}（点击切换）`}
          style={{
            width: '100%',
            padding: '8px 4px',
            borderRadius: 9,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            color: 'var(--text-secondary)'
          }}
        >
          {appearance === '黑夜模式' ? (
            <Moon size={16} />
          ) : appearance === '白天模式' ? (
            <Sun size={16} />
          ) : (
            <Monitor size={16} />
          )}
          <span style={{ fontSize: 10 }}>{appearance.replace('模式', '')}</span>
        </button>

        <button
          onClick={() => openSettings('storage', 'center')}
          title="设置中心"
          style={{
            width: '100%',
            padding: '8px 4px',
            borderRadius: 9,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            color: 'var(--text-secondary)'
          }}
        >
          <Settings size={16} />
          <span style={{ fontSize: 10 }}>设置</span>
        </button>
      </div>
    </aside>
  );
};
