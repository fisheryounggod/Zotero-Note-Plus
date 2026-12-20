/* global React, ReactDOM, ExcalidrawLib, Zotero */
(function () {
  "use strict";

  const e = React.createElement;
  const { useState, useEffect, useRef, useCallback } = React;

  function getSessionId() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      return params.get("session") || "";
    } catch {
      return "";
    }
  }

  function getBridge() {
    try {
      if (typeof Zotero !== "undefined" && Zotero.NotesPlus && Zotero.NotesPlus.excalidrawBridge) {
        return Zotero.NotesPlus.excalidrawBridge;
      }
      if (window.parent && window.parent.Zotero && window.parent.Zotero.NotesPlus) {
        return window.parent.Zotero.NotesPlus.excalidrawBridge;
      }
      if (window.top && window.top.Zotero && window.top.Zotero.NotesPlus) {
        return window.top.Zotero.NotesPlus.excalidrawBridge;
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * Sanitizes persisted Excalidraw `appState` (especially from Obsidian `.excalidraw.md`)
   * so transient or non-Map fields (like `collaborators: []` or `{}`) never crash Excalidraw 0.17.
   */
  /**
   * Adapts Obsidian Excalidraw `stickynote` elements into Excalidraw 0.17-compatible `rectangle`
   * elements (tagged via `customData.__npStickyNote`) for rendering/editing inside Zotero,
   * and restores them back to `type: "stickynote"` on save.
   */
  function adaptElementsForEditor(elements) {
    if (!Array.isArray(elements)) return [];
    return elements.map((el) => {
      if (!el || el.type !== "stickynote") return el;
      const prevCustom =
        el.customData && typeof el.customData === "object" ? el.customData : {};
      return Object.assign({}, el, {
        type: "rectangle",
        customData: Object.assign({}, prevCustom, {
          __npStickyNote: true,
          __npBaseHeight: typeof el.baseHeight === "number" ? el.baseHeight : el.height,
        }),
      });
    });
  }

  function restoreElementsForDisk(elements) {
    if (!Array.isArray(elements)) return [];
    return elements.map((el) => {
      if (!el || !el.customData || el.customData.__npStickyNote !== true) return el;
      const restCustom = Object.assign({}, el.customData);
      const savedBaseH = restCustom.__npBaseHeight;
      delete restCustom.__npStickyNote;
      delete restCustom.__npBaseHeight;
      const out = Object.assign({}, el, {
        type: "stickynote",
        baseHeight:
          typeof el.height === "number" && Number.isFinite(el.height) ? el.height : savedBaseH,
        roundness: el.roundness || { type: 2 },
      });
      if (Object.keys(restCustom).length > 0) {
        out.customData = restCustom;
      } else {
        delete out.customData;
      }
      return out;
    });
  }

  function sanitizeInitialAppState(rawAppState) {
    const out = { viewBackgroundColor: "#ffffff" };
    if (!rawAppState || typeof rawAppState !== "object") {
      out.collaborators = new Map();
      return out;
    }
    const skipKeys = {
      collaborators: true,
      selectedElementIds: true,
      selectedGroupIds: true,
      editingElement: true,
      editingGroupId: true,
      draggingElement: true,
      resizingElement: true,
      selectionElement: true,
      multiElement: true,
      openMenu: true,
      openPopup: true,
      openDialog: true,
      contextMenu: true,
      toast: true,
    };
    for (const key of Object.keys(rawAppState)) {
      if (skipKeys[key]) continue;
      const val = rawAppState[key];
      if (val !== undefined) out[key] = val;
    }
    out.collaborators = new Map();
    return out;
  }

  class ExcalidrawErrorBoundary extends React.Component {
    constructor(props) {
      super(props);
      this.state = { error: null };
    }
    static getDerivedStateFromError(error) {
      return { error };
    }
    render() {
      if (this.state.error) {
        const msg =
          (this.state.error && (this.state.error.stack || this.state.error.message)) ||
          String(this.state.error);
        return e(
          "div",
          { className: "np-ex-error-box" },
          e("h3", null, "Excalidraw 渲染出错"),
          e("pre", null, msg),
          e(
            "button",
            {
              type: "button",
              className: "np-ex-btn is-primary",
              onClick: () => this.setState({ error: null }),
            },
            "重试渲染",
          ),
        );
      }
      return this.props.children;
    }
  }

  function App() {
    const sessionId = useRef(getSessionId()).current;
    const bridge = useRef(getBridge()).current;
    const bootedRef = useRef(false);

    const [canvases, setCanvases] = useState([]);
    const [activeFilePath, setActiveFilePath] = useState("");
    const [folderHint, setFolderHint] = useState("");
    const [sceneKey, setSceneKey] = useState(0);
    const [initialData, setInitialData] = useState(null);
    const [status, setStatus] = useState({ text: "加载中…", kind: "normal" });
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [noteQuery, setNoteQuery] = useState("");
    const [notesList, setNotesList] = useState([]);
    const [notesLoading, setNotesLoading] = useState(false);
    const [selectedNoteUids, setSelectedNoteUids] = useState(() => new Set());
    const [cardContentMode, setCardContentMode] = useState(() =>
      bridge && bridge.getCardContentMode ? bridge.getCardContentMode() : "excerpt",
    );
    const [newModalOpen, setNewModalOpen] = useState(false);
    const [newCanvasName, setNewCanvasName] = useState("");

    const excalidrawApiRef = useRef(null);
    const fileMetaRef = useRef(null);
    const activePathRef = useRef("");
    const latestSceneRef = useRef(null);
    const saveTimerRef = useRef(null);
    const dirtyRef = useRef(false);
    const lastSavedSigRef = useRef("");

    const refreshCanvasList = useCallback(async () => {
      if (!bridge) return [];
      try {
        const [list, folder] = await Promise.all([
          bridge.listCanvases(),
          bridge.getFolderPath(),
        ]);
        setCanvases(Array.isArray(list) ? list : []);
        setFolderHint(folder || "");
        return list || [];
      } catch {
        return [];
      }
    }, [bridge]);

    const saveNow = useCallback(
      async (silent) => {
        if (!bridge || !activePathRef.current) return;
        const api = excalidrawApiRef.current;
        const scene = api
          ? {
              elements: api.getSceneElementsIncludingDeleted
                ? api.getSceneElementsIncludingDeleted()
                : api.getSceneElements(),
              appState: api.getAppState(),
              files: api.getFiles(),
            }
          : latestSceneRef.current;
        if (!scene) return;

        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        try {
          if (!silent) setStatus({ text: "保存中…", kind: "dirty" });
          const persistedScene = {
            elements: restoreElementsForDisk(scene.elements || []),
            appState: scene.appState,
            files: scene.files,
          };
          await bridge.saveCanvas(activePathRef.current, persistedScene, fileMetaRef.current || {});
          dirtyRef.current = false;
          const nowStr = new Date().toLocaleTimeString("zh-CN", { hour12: false });
          setStatus({ text: `已保存 (${nowStr})`, kind: "normal" });
        } catch (err) {
          setStatus({
            text: `保存失败：${err && err.message ? err.message : String(err)}`,
            kind: "error",
          });
        }
      },
      [bridge],
    );

    const loadFileIntoEditor = useCallback(
      async (filePath) => {
        if (!bridge || !filePath) return;
        setStatus({ text: "加载画布中…", kind: "normal" });
        try {
          const parsed = await bridge.loadCanvas(filePath);
          activePathRef.current = filePath;
          setActiveFilePath(filePath);
          fileMetaRef.current = {
            format: parsed.format,
            compressed: parsed.compressed,
            frontmatter: parsed.frontmatter,
            embeddedFilesSection: parsed.embeddedFilesSection,
          };
          const scene = parsed.scene || { elements: [], appState: {}, files: {} };
          const editorElements = adaptElementsForEditor(
            Array.isArray(scene.elements) ? scene.elements : [],
          );
          latestSceneRef.current = {
            elements: editorElements,
            appState: scene.appState,
            files: scene.files,
          };
          lastSavedSigRef.current = `${editorElements.length}:${Object.keys(scene.files || {}).length}`;
          dirtyRef.current = false;
          setInitialData({
            elements: editorElements,
            appState: sanitizeInitialAppState(scene.appState),
            files: scene.files && typeof scene.files === "object" ? scene.files : {},
            scrollToContent: editorElements.some((el) => el && !el.isDeleted),
          });
          setSceneKey((k) => k + 1);
          await bridge.switchSessionFile(sessionId, filePath);
          await refreshCanvasList();
          setStatus({ text: "已加载 · 与 Obsidian 实时同步", kind: "normal" });
        } catch (err) {
          setInitialData((prev) =>
            prev || {
              elements: [],
              appState: sanitizeInitialAppState(null),
              files: {},
              scrollToContent: false,
            },
          );
          setStatus({
            text: `加载失败：${err && err.message ? err.message : String(err)}`,
            kind: "error",
          });
        }
      },
      [bridge, refreshCanvasList, sessionId],
    );

    // Initial boot (runs once per tab session)
    useEffect(() => {
      if (bootedRef.current) return;
      bootedRef.current = true;
      if (!bridge) {
        setInitialData({
          elements: [],
          appState: sanitizeInitialAppState(null),
          files: {},
          scrollToContent: false,
        });
        setStatus({ text: "未能连接到 Notes-Plus 桥接服务（仅离线预览模式）", kind: "error" });
        return;
      }
      let cancelled = false;
      (async () => {
        try {
          const session = bridge.getSession(sessionId);
          let targetPath = session && session.filePath ? session.filePath : "";
          const list = await refreshCanvasList();
          if (!targetPath) {
            if (list.length > 0) {
              targetPath = list[0].filePath;
            } else {
              const created = await bridge.createCanvas(
                `思维导图-${new Date().toISOString().slice(0, 10)}`,
              );
              targetPath = created.filePath;
            }
          }
          if (!cancelled && targetPath) {
            await loadFileIntoEditor(targetPath);
          } else if (!cancelled) {
            setInitialData({
              elements: [],
              appState: sanitizeInitialAppState(null),
              files: {},
              scrollToContent: false,
            });
          }
        } catch (err) {
          if (!cancelled) {
            setInitialData({
              elements: [],
              appState: sanitizeInitialAppState(null),
              files: {},
              scrollToContent: false,
            });
            setStatus({
              text: `初始化失败：${err && err.message ? err.message : String(err)}`,
              kind: "error",
            });
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [bridge, loadFileIntoEditor, refreshCanvasList, sessionId]);

    // Register live update handlers so Notes Summary / Zotero menu can push cards live into open tab
    useEffect(() => {
      if (!bridge || !sessionId) return;
      const appendLive = (addedElements, addedFiles) => {
        const api = excalidrawApiRef.current;
        if (!api) return;
        if (addedFiles && Object.keys(addedFiles).length > 0 && api.addFiles) {
          api.addFiles(Object.values(addedFiles));
        }
        const adapted = adaptElementsForEditor(addedElements || []);
        const current = api.getSceneElementsIncludingDeleted
          ? api.getSceneElementsIncludingDeleted()
          : api.getSceneElements();
        const nextElements = [...current, ...adapted];
        api.updateScene({ elements: nextElements });
        if (api.scrollToContent && adapted.length) {
          setTimeout(() => {
            try {
              api.scrollToContent(adapted, { fitToViewport: false, animate: true });
            } catch {
              // ignore
            }
          }, 60);
        }
        const nowStr = new Date().toLocaleTimeString("zh-CN", { hour12: false });
        setStatus({ text: `已实时插入笔记卡片 (${nowStr})`, kind: "normal" });
      };

      bridge.registerLiveHandlers(sessionId, {
        appendElements: appendLive,
        reloadFromDisk: () => {
          if (activePathRef.current) {
            void loadFileIntoEditor(activePathRef.current);
          }
        },
        saveBeforeClose: () => saveNow(true),
      });
      return () => {
        if (dirtyRef.current) {
          void saveNow(true);
        }
        bridge.unregisterLiveHandlers(sessionId);
      };
    }, [bridge, loadFileIntoEditor, saveNow, sessionId]);

    // Keyboard Cmd/Ctrl+S shortcut
    useEffect(() => {
      const onKey = (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.key && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          void saveNow(false);
        }
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
    }, [saveNow]);

    // Load quick notes when sidebar is open
    const loadSidebarNotes = useCallback(
      async (q) => {
        if (!bridge) return;
        setNotesLoading(true);
        try {
          const items = await bridge.listQuickNotes(q || "");
          setNotesList(Array.isArray(items) ? items : []);
        } catch {
          setNotesList([]);
        } finally {
          setNotesLoading(false);
        }
      },
      [bridge],
    );

    useEffect(() => {
      if (!sidebarOpen) return;
      const timer = setTimeout(() => {
        void loadSidebarNotes(noteQuery);
      }, 150);
      return () => clearTimeout(timer);
    }, [sidebarOpen, noteQuery, loadSidebarNotes]);

    const handleExcalidrawChange = useCallback(
      (elements, appState, files) => {
        latestSceneRef.current = { elements, appState, files };
        // Build lightweight change signature so pure mouse-moves don't trigger disk writes
        let versionSum = 0;
        let activeCount = 0;
        for (let i = 0; i < elements.length; i += 1) {
          const el = elements[i];
          if (!el.isDeleted) activeCount += 1;
          versionSum += (el.version || 0) + (el.versionNonce || 0);
        }
        const bg = (appState && appState.viewBackgroundColor) || "";
        const fileCount = files ? Object.keys(files).length : 0;
        const sig = `${activeCount}:${versionSum}:${bg}:${fileCount}`;
        if (!lastSavedSigRef.current) {
          lastSavedSigRef.current = sig;
          return;
        }
        if (sig === lastSavedSigRef.current) return;
        lastSavedSigRef.current = sig;
        dirtyRef.current = true;
        setStatus({ text: "有未保存更改…", kind: "dirty" });

        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = setTimeout(() => {
          void saveNow(false);
        }, 1200);
      },
      [saveNow],
    );

    const handleSwitchCanvas = async (nextPath) => {
      if (!nextPath || nextPath === activePathRef.current) return;
      if (dirtyRef.current) {
        await saveNow(true);
      }
      await loadFileIntoEditor(nextPath);
    };

    const handleCreateNewCanvas = async () => {
      if (!bridge) return;
      const name = newCanvasName.trim() || `思维导图-${new Date().toISOString().slice(0, 10)}`;
      setNewModalOpen(false);
      setNewCanvasName("");
      if (dirtyRef.current) {
        await saveNow(true);
      }
      try {
        const created = await bridge.createCanvas(name);
        await loadFileIntoEditor(created.filePath);
      } catch (err) {
        setStatus({
          text: `新建失败：${err && err.message ? err.message : String(err)}`,
          kind: "error",
        });
      }
    };

    const handleInsertRecords = async (records) => {
      if (!bridge || !records || !records.length) return;
      const api = excalidrawApiRef.current;
      const existing = api
        ? api.getSceneElementsIncludingDeleted
          ? api.getSceneElementsIncludingDeleted()
          : api.getSceneElements()
        : (latestSceneRef.current && latestSceneRef.current.elements) || [];

      try {
        setStatus({ text: `正在插入 ${records.length} 条笔记…`, kind: "dirty" });
        const { newElements, newFiles } = await bridge.buildElementsForRecords(
          records,
          existing,
          cardContentMode,
        );
        const adapted = adaptElementsForEditor(newElements || []);
        if (api) {
          if (newFiles && Object.keys(newFiles).length > 0 && api.addFiles) {
            api.addFiles(Object.values(newFiles));
          }
          api.updateScene({ elements: [...existing, ...adapted] });
          if (api.scrollToContent && adapted.length) {
            setTimeout(() => {
              try {
                api.scrollToContent(adapted, { fitToViewport: false, animate: true });
              } catch {
                // ignore
              }
            }, 60);
          }
        }
        await saveNow(false);
        setSelectedNoteUids(new Set());
      } catch (err) {
        setStatus({
          text: `插入笔记失败：${err && err.message ? err.message : String(err)}`,
          kind: "error",
        });
      }
    };

    const handleLinkOpen = useCallback(
      (element, event) => {
        const link = element && element.link;
        if (!link || !bridge) return;
        if (event && event.preventDefault) event.preventDefault();
        void bridge.openLink(link);
      },
      [bridge],
    );

    const toggleSelectNote = (uid) => {
      setSelectedNoteUids((prev) => {
        const next = new Set(prev);
        if (next.has(uid)) next.delete(uid);
        else next.add(uid);
        return next;
      });
    };

    const ExcalidrawComp =
      typeof ExcalidrawLib !== "undefined" && ExcalidrawLib ? ExcalidrawLib.Excalidraw : null;

    return e(
      "div",
      { className: "np-ex-shell" },
      // Top toolbar
      e(
        "div",
        { className: "np-ex-topbar" },
        e("span", { className: "np-ex-brand" }, "Excalidraw"),
        e(
          "select",
          {
            className: "np-ex-select",
            value: activeFilePath,
            title: activeFilePath || "选择画布",
            onChange: (ev) => void handleSwitchCanvas(ev.target.value),
          },
          canvases.length
            ? canvases.map((c) =>
                e("option", { key: c.filePath, value: c.filePath }, c.displayName),
              )
            : e("option", { value: activeFilePath }, activeFilePath ? "当前画布" : "暂无画布"),
        ),
        e(
          "button",
          {
            type: "button",
            className: "np-ex-btn",
            onClick: () => {
              setNewCanvasName(`思维导图-${new Date().toISOString().slice(0, 10)}`);
              setNewModalOpen(true);
            },
          },
          "＋ 新建画布",
        ),
        e(
          "button",
          {
            type: "button",
            className: "np-ex-btn",
            title: "打开任意本地 .excalidraw.md / .excalidraw 文件",
            onClick: async () => {
              if (!bridge || !bridge.pickFile) return;
              const picked = await bridge.pickFile();
              if (picked) {
                await handleSwitchCanvas(picked);
              }
            },
          },
          "📂 打开文件",
        ),
        e(
          "button",
          {
            type: "button",
            className: "np-ex-btn is-primary",
            title: "保存到 Obsidian projects/Mindmaps (Cmd/Ctrl+S)",
            onClick: () => void saveNow(false),
          },
          "保存",
        ),
        e(
          "button",
          {
            type: "button",
            className: "np-ex-btn",
            title: "从磁盘重新加载（同步 Obsidian 中的修改）",
            onClick: () => {
              if (activePathRef.current) void loadFileIntoEditor(activePathRef.current);
            },
          },
          "↻ 同步",
        ),
        e(
          "button",
          {
            type: "button",
            className: `np-ex-btn${sidebarOpen ? " is-active" : ""}`,
            title: "展开/收起 Zotero & EasyRead 笔记侧栏，快速加入画布",
            onClick: () => setSidebarOpen((v) => !v),
          },
          "笔记库侧栏",
        ),
        e(
          "button",
          {
            type: "button",
            className: "np-ex-btn",
            title: "在 Obsidian Excalidraw 中打开当前画布",
            onClick: () => {
              if (bridge && activePathRef.current) {
                void bridge.openInObsidian(activePathRef.current);
              }
            },
          },
          "Obsidian 打开",
        ),
        e("span", { className: "np-ex-spacer" }),
        e(
          "span",
          {
            className: `np-ex-status${status.kind === "dirty" ? " is-dirty" : status.kind === "error" ? " is-error" : ""}`,
            title: activeFilePath || folderHint,
          },
          status.text,
        ),
      ),

      // Main workspace: Canvas + optional right Notes Sidebar
      e(
        "div",
        { className: "np-ex-workspace" },
        e(
          "div",
          { className: "np-ex-canvas-host" },
          ExcalidrawComp && initialData
            ? e(ExcalidrawComp, {
                key: sceneKey,
                initialData,
                langCode: "zh-CN",
                excalidrawAPI: (api) => {
                  excalidrawApiRef.current = api;
                },
                onChange: handleExcalidrawChange,
                onLinkOpen: handleLinkOpen,
                UIOptions: {
                  canvasActions: {
                    loadScene: true,
                    saveAsImage: true,
                    export: { saveFileToDisk: true },
                  },
                },
              })
            : e(
                "div",
                { className: "np-ex-loading" },
                ExcalidrawComp ? "正在加载画布内容…" : "Excalidraw 组件加载失败",
              ),
        ),

        sidebarOpen
          ? e(
              "aside",
              { className: "np-ex-sidebar" },
              e(
                "div",
                { className: "np-ex-sidebar-head" },
                e(
                  "div",
                  { className: "np-ex-sidebar-title-row" },
                  e("span", { className: "np-ex-sidebar-title" }, "Zotero / EasyRead 笔记"),
                  e(
                    "select",
                    {
                      className: "np-ex-btn",
                      title: "切换加入白板的便利贴内容模式",
                      value: cardContentMode,
                      onChange: (ev) => {
                        const next = ev.target.value;
                        setCardContentMode(next);
                        if (bridge && bridge.setCardContentMode) {
                          bridge.setCardContentMode(next);
                        }
                      },
                    },
                    e("option", { value: "excerpt" }, "仅摘录"),
                    e("option", { value: "excerpt+comment" }, "摘录 + 注释"),
                  ),
                  e(
                    "button",
                    {
                      type: "button",
                      className: "np-ex-btn",
                      onClick: () => void loadSidebarNotes(noteQuery),
                    },
                    "刷新",
                  ),
                ),
                e("input", {
                  type: "text",
                  className: "np-ex-search",
                  placeholder: "搜索文献、摘录、批注或标签…",
                  value: noteQuery,
                  onChange: (ev) => setNoteQuery(ev.target.value),
                }),
                selectedNoteUids.size > 0
                  ? e(
                      "div",
                      { className: "np-ex-sidebar-actions" },
                      e(
                        "button",
                        {
                          type: "button",
                          className: "np-ex-btn is-primary",
                          onClick: () => {
                            const picked = notesList.filter((n) => selectedNoteUids.has(n.uid));
                            void handleInsertRecords(picked);
                          },
                        },
                        `批量加入画布 (${selectedNoteUids.size})`,
                      ),
                      e(
                        "button",
                        {
                          type: "button",
                          className: "np-ex-btn",
                          onClick: () => setSelectedNoteUids(new Set()),
                        },
                        "清空",
                      ),
                    )
                  : null,
              ),
              e(
                "div",
                { className: "np-ex-sidebar-list" },
                notesLoading
                  ? e("div", { className: "np-ex-empty" }, "正在加载笔记…")
                  : notesList.length === 0
                    ? e("div", { className: "np-ex-empty" }, "暂无匹配的笔记")
                    : notesList.map((rec) => {
                        const checked = selectedNoteUids.has(rec.uid);
                        return e(
                          "div",
                          {
                            key: rec.uid,
                            className: `np-ex-note-card${checked ? " is-selected" : ""}`,
                            style: { borderLeftColor: rec.color || "#eab308" },
                          },
                          e(
                            "div",
                            { className: "np-ex-note-card-top" },
                            e(
                              "label",
                              { className: "np-ex-note-check-label" },
                              e("input", {
                                type: "checkbox",
                                checked,
                                onChange: () => toggleSelectNote(rec.uid),
                              }),
                              e(
                                "span",
                                {
                                  className: "np-ex-note-source",
                                  title: `${rec.parentTitle}${rec.pageLabel ? ` · p.${rec.pageLabel}` : ""}`,
                                },
                                `${rec.format === "EASYREAD" ? "[ER] " : ""}${rec.parentTitle}${rec.pageLabel ? ` · p.${rec.pageLabel}` : ""}`,
                              ),
                            ),
                            e(
                              "button",
                              {
                                type: "button",
                                className: "np-ex-btn",
                                onClick: () => void handleInsertRecords([rec]),
                              },
                              "＋ 加入",
                            ),
                          ),
                          rec.text
                            ? e("div", { className: "np-ex-note-quote" }, rec.text)
                            : null,
                          rec.comment
                            ? e("div", { className: "np-ex-note-comment" }, rec.comment)
                            : null,
                        );
                      }),
              ),
            )
          : null,
      ),

      // New Canvas Modal
      newModalOpen
        ? e(
            "div",
            {
              className: "np-ex-modal-backdrop",
              onClick: (ev) => {
                if (ev.target === ev.currentTarget) setNewModalOpen(false);
              },
            },
            e(
              "div",
              { className: "np-ex-modal" },
              e("h3", null, "新建 Excalidraw 白板"),
              e("p", null, `将保存为 Obsidian 原生 .excalidraw.md 文件至：${folderHint || "projects/Mindmaps"}`),
              e("input", {
                type: "text",
                className: "np-ex-search",
                autoFocus: true,
                placeholder: "输入画布名称（无需填后缀）",
                value: newCanvasName,
                onChange: (ev) => setNewCanvasName(ev.target.value),
                onKeyDown: (ev) => {
                  if (ev.key === "Enter") void handleCreateNewCanvas();
                  else if (ev.key === "Escape") setNewModalOpen(false);
                },
              }),
              e(
                "div",
                { className: "np-ex-modal-actions" },
                e(
                  "button",
                  {
                    type: "button",
                    className: "np-ex-btn",
                    onClick: () => setNewModalOpen(false),
                  },
                  "取消",
                ),
                e(
                  "button",
                  {
                    type: "button",
                    className: "np-ex-btn is-primary",
                    onClick: () => void handleCreateNewCanvas(),
                  },
                  "创建并打开",
                ),
              ),
            ),
          )
        : null,
    );
  }

  function mount() {
    const rootEl = document.getElementById("np-excalidraw-root");
    if (!rootEl) return;
    rootEl.dataset.npMounted = "1";
    const appTree = e(ExcalidrawErrorBoundary, null, e(App));
    if (ReactDOM.createRoot) {
      ReactDOM.createRoot(rootEl).render(appTree);
    } else {
      ReactDOM.render(appTree, rootEl);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
