import { cesiumExtsVersion, cesiumVersion } from "cesium-exts";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";

import type { ConsoleMessage, ConsoleMessageType } from "@/components/ConsoleMirror/ConsoleMirror";
import type { ActiveView, GalleryCategory, GalleryItem } from "@/types/sandcastle";

import { AppSidebar } from "@/components/app-sidebar";
import Bucket from "@/components/Bucket/Bucket";
import ConsoleMirror from "@/components/ConsoleMirror/ConsoleMirror";
import Gallery from "@/components/Gallery/Gallery";
import { Icon } from "@/components/icon";
import SandcastleEditor, { type SandcastleEditorHandle } from "@/components/SandcastleEditor/SandcastleEditor";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCodeState } from "@/hooks/useCodeState";
import { rememberEditor, useUrlSharing } from "@/hooks/useUrlSharing";
import { getExampleEntry } from "@/util/gallery";

/** 主视图顶栏展示的库版本。 */
const LIBRARY_VERSIONS = [
  { label: "cesium-exts", version: cesiumExtsVersion() },
  { label: "Cesium", version: cesiumVersion() }
] as const;

const MAX_CONSOLE_MESSAGES = 1000;

function VersionBar() {
  return (
    <header className="flex h-9 shrink-0 items-center justify-between gap-3 border-b bg-background px-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-hidden="true" />
        <span className="truncate text-sm font-medium tracking-tight text-foreground">cesium-exts</span>
      </div>

      <dl className="flex shrink-0 items-center gap-1.5">
        {LIBRARY_VERSIONS.map(item => (
          <div key={item.label} className="flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1">
            <dt className="text-xs leading-none text-muted-foreground">{item.label}</dt>
            <dd className="font-mono text-xs leading-none font-medium text-foreground tabular-nums">{item.version}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}

function App() {
  const [{ category, draft, committed, runNumber, highlightedLine }, dispatch] = useCodeState();
  const editorRef = useRef<SandcastleEditorHandle>(null);

  // 浏览画廊不会切换当前预览，选中示例后才加载对应引擎。
  const [activeView, setActiveView] = useState<ActiveView>(committed.galleryId ? category : "editor");
  const [activeTab, setActiveTab] = useState("javascript");
  const draftField = activeTab === "javascript" ? "code" : "html";
  const [shareToast, setShareToast] = useState(false);

  const copyShareLink = useUrlSharing(category, committed, entry => {
    if (!entry) {
      dispatch({ type: "clearShare" });
      return;
    }
    dispatch({ type: "loadSource", entry });
    setActiveView("editor");
    setActiveTab("javascript");
  });

  const handleShare = async () => {
    if (await copyShareLink(draft)) {
      setShareToast(true);
      setTimeout(() => setShareToast(false), 2000);
    }
  };

  const handleOpenEditor = (target: GalleryCategory) => {
    rememberEditor(target);
    dispatch({ type: "selectEditor", category: target });
    setActiveView("editor");
  };

  const handleRunExample = (item: GalleryItem) => {
    dispatch({ type: "loadSource", entry: getExampleEntry(item) });
  };

  const handleSelectExample = (item: GalleryItem) => {
    handleRunExample(item);
    setActiveView("editor");
  };

  const handleHighlightLine = useCallback((line: number) => dispatch({ type: "highlight", line }), [dispatch]);

  // 控制台消息列表：由 Bucket 通过 postMessage 回传，ConsoleMirror 渲染
  const [consoleMessages, setConsoleMessages] = useState<ConsoleMessage[]>([]);
  // 收起后面板只留 36px 顶栏，再展开时回到收起前的高度
  const consolePanelRef = usePanelRef();
  const [consoleCollapsed, setConsoleCollapsed] = useState(true);

  // 默认收起。先记一档展开高度再 collapse，否则第一次展开没有可恢复的尺寸。
  useEffect(() => {
    const panel = consolePanelRef.current;
    if (!panel) return;
    panel.resize(100);
    panel.collapse();
  }, [consolePanelRef]);

  const toggleConsole = useCallback(() => {
    const panel = consolePanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [consolePanelRef]);

  /**
   * 追加一条控制台消息。
   * 超过 1000 条时丢弃最旧的消息，防止内存无限增长。
   */
  const appendConsole = useCallback((type: ConsoleMessageType, message: string) => {
    setConsoleMessages(prev => {
      const next = [...prev, { type, message, id: crypto.randomUUID() }];
      return next.slice(-MAX_CONSOLE_MESSAGES);
    });
  }, []);

  /** 用户点击控制台「清空」按钮时调用 */
  const clearConsole = useCallback(() => {
    setConsoleMessages([]);
  }, []);

  /**
   * 在 Bucket 重新运行代码前重置控制台。
   * @param options.showMessage  是否显示一条「控制台已清空」提示（而非完全空白）
   */
  const resetConsole = useCallback((options?: { showMessage?: boolean }) => {
    if (options?.showMessage) {
      setConsoleMessages([{ type: "log", message: "控制台已清空", id: crypto.randomUUID() }]);
    } else {
      setConsoleMessages([]);
    }
  }, []);

  return (
    // 根容器:顶栏版本号 + 下方左栏 | 中栏 | 右栏
    <div className="flex h-screen w-screen flex-col">
      <VersionBar />
      {/* 水平方向可缩放面板组:左栏 | 中栏 | 右栏 */}
      <ResizablePanelGroup orientation="horizontal" className="h-auto min-h-0 flex-1">
        <AppSidebar
          activeView={activeView}
          editorCategory={category}
          onOpenGallery={setActiveView}
          onOpenEditor={handleOpenEditor}
        />

        {/* 中间主面板:主内容区 */}
        <ResizablePanel defaultSize={600} minSize={400} className="flex flex-col m-1.25!">
          <div className="h-full flex flex-col">
            {activeView !== "editor" ? (
              // 画廊模式:展示内置示例列表
              <Gallery
                category={activeView}
                activeId={committed.galleryId}
                onRun={handleRunExample}
                onSelect={handleSelectExample}
              />
            ) : (
              // 编辑器模式:Tab 切换 JS / HTML，顶栏放置撤销/重做/分享/运行
              <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full h-full flex flex-col">
                <TabsList variant="line" className="flex w-full items-center justify-between px-2">
                  <div>
                    <TabsTrigger value="javascript">Javascript</TabsTrigger>
                    <TabsTrigger value="html">HTML/CSS</TabsTrigger>
                  </div>

                  {/* 工具按钮组:撤销 / 重做 / 分享 / 运行 */}
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title="撤销 (Ctrl+Z)"
                      onClick={() => editorRef.current?.undo()}
                    >
                      <Icon icon="mdi:undo" className="text-sm" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title="重做 (Ctrl+Shift+Z)"
                      onClick={() => editorRef.current?.redo()}
                    >
                      <Icon icon="mdi:redo" className="text-sm" />
                    </Button>
                    <Button onClick={handleShare} variant="outline" size="sm" title="分享链接">
                      <Icon icon="mdi:share-variant" className="text-sm" />
                    </Button>
                    <Button variant="default" size="sm" onClick={() => dispatch({ type: "run" })}>
                      <Icon icon="mdi:play" className="text-sm" />
                      运行
                    </Button>
                  </div>
                </TabsList>

                <div className="min-h-0 flex-1">
                  <SandcastleEditor
                    key={category}
                    ref={editorRef}
                    language={activeTab}
                    value={draft[draftField]}
                    highlightLine={draftField === "code" ? highlightedLine : null}
                    onChange={value => dispatch({ type: "updateDraft", field: draftField, value })}
                  />
                </div>
              </Tabs>
            )}
          </div>
        </ResizablePanel>

        {/* 可拖拽分隔手柄 */}
        <ResizableHandle withHandle />

        {/* 右侧面板:内部嵌套垂直方向的可缩放面板组 */}
        <ResizablePanel minSize={200}>
          <ResizablePanelGroup orientation="vertical">
            {/* 右上面板:Bucket - iframe 内执行用户代码 */}
            <ResizablePanel minSize={20}>
              <Bucket
                code={committed.code}
                html={committed.html}
                runNumber={runNumber}
                highlightLine={handleHighlightLine}
                appendConsole={appendConsole}
                resetConsole={resetConsole}
              />
            </ResizablePanel>

            <ResizableHandle withHandle />

            {/* 右下面板:ConsoleMirror - 展示运行时控制台输出。收起后只保留顶栏 */}
            <ResizablePanel
              panelRef={consolePanelRef}
              collapsible
              collapsedSize={36}
              minSize={36}
              defaultSize={36}
              onResize={() => {
                const next = consolePanelRef.current?.isCollapsed() ?? false;
                setConsoleCollapsed(prev => (prev === next ? prev : next));
              }}
            >
              <ConsoleMirror
                messages={consoleMessages}
                onClear={clearConsole}
                collapsed={consoleCollapsed}
                onToggleCollapsed={toggleConsole}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        {/* 分享成功提示 */}
        {shareToast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 rounded-md bg-foreground text-background px-4 py-2 text-sm shadow-lg z-50">
            链接已复制到剪贴板
          </div>
        )}
      </ResizablePanelGroup>
    </div>
  );
}

export default App;
