import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import ReactFlow, { Background, Controls, MiniMap } from 'reactflow';
import Editor from '@monaco-editor/react';
import 'reactflow/dist/style.css';
import './index.css';
import { translateFolderToFlow, translateFlowToCode } from './services/aiService';
import { useHistory } from './hooks/useHistory';

// --- File Tree Helpers ---
function buildFileTree(files) {
  const root = { name: 'root', type: 'folder', children: {}, path: '' };

  files.forEach(file => {
    const parts = file.path.split('/');
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === parts.length - 1) {
        current.children[part] = { name: part, type: 'file', fileObj: file, path: file.path };
      } else {
        if (!current.children[part]) {
          current.children[part] = { name: part, type: 'folder', children: {}, path: parts.slice(0, i + 1).join('/') };
        }
        current = current.children[part];
      }
    }
  });

  return root;
}

function getFileIcon(name) {
  if (name.endsWith('.jsx') || name.endsWith('.tsx')) return '⚛️';
  if (name.endsWith('.js')) return '🟨';
  if (name.endsWith('.ts')) return '🟦';
  if (name.endsWith('.json')) return '{}';
  if (name.endsWith('.css')) return '🎨';
  return '📄';
}

function FileTreeNode({ node, level, activeFile, onFileSelect }) {
  const [isOpen, setIsOpen] = useState(false);

  if (node.type === 'file') {
    const isActive = activeFile && activeFile.path === node.fileObj.path;
    return (
      <li 
        className={`tree-file ${isActive ? 'active' : ''}`}
        style={{ paddingLeft: `${level * 16 + 12}px` }}
        onClick={(e) => {
          e.stopPropagation();
          onFileSelect(node.fileObj);
        }}
      >
        <span className="file-icon">{getFileIcon(node.name)}</span>
        <span className="file-name">{node.name} {node.fileObj.isUnsaved && <span className="unsaved-dot">•</span>}</span>
      </li>
    );
  }

  return (
    <li className="tree-folder">
      <div 
        className="folder-header"
        style={{ paddingLeft: `${level * 16 + 12}px` }}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen(!isOpen);
        }}
      >
        <span className="folder-icon">{isOpen ? '📂' : '📁'}</span>
        <span className="folder-name">{node.name}</span>
      </div>
      {isOpen && (
        <ul className="folder-children">
          {Object.values(node.children).map(child => (
            <FileTreeNode 
              key={child.path} 
              node={child} 
              level={level + 1} 
              activeFile={activeFile} 
              onFileSelect={onFileSelect} 
            />
          ))}
        </ul>
      )}
    </li>
  );
}
// -------------------------

function App() {
  const [files, setFiles] = useState([]);
  const [activeFile, setActiveFile] = useState(null);
  
  const { state: nodes, set: setNodes, undo: undoNodes, redo: redoNodes, clear: clearNodes } = useHistory([]);
  const [edges, setEdges] = useState([]);
  const [storySegments, setStorySegments] = useState([]);
  
  // Layout State
  const [panes, setPanes] = useState({
    explorer: true,
    code: true,
    flow: true,
    story: true
  });
  
  const togglePane = (pane) => {
    setPanes(prev => ({ ...prev, [pane]: !prev[pane] }));
  };
  
  const [isTranslating, setIsTranslating] = useState(false);
  const [isImplementing, setIsImplementing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  
  // Unified selection (syncs Flow <-> Story <-> Code)
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  
  const editorRef = useRef(null);
  const decorationsRef = useRef([]);
  const [pendingHighlight, setPendingHighlight] = useState(null);
  const storyScrollRef = useRef(null);

  // Stable refs so the keydown handler never re-registers on every render
  const undoNodesRef = useRef(undoNodes);
  const redoNodesRef = useRef(redoNodes);
  useEffect(() => {
    undoNodesRef.current = undoNodes;
    redoNodesRef.current = redoNodes;
  }, [undoNodes, redoNodes]);

  const fileTree = useMemo(() => buildFileTree(files), [files]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (document.activeElement.className === 'monaco-mouse-cursor-text') return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        if (e.shiftKey) {
          redoNodesRef.current();
        } else {
          undoNodesRef.current();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []); // stable refs mean this registers exactly once

  useEffect(() => {
    if (pendingHighlight && activeFile && pendingHighlight.fileName === activeFile.path && editorRef.current && window.monaco) {
      applyHighlight(pendingHighlight.lineStart, pendingHighlight.lineEnd);
      setPendingHighlight(null);
    }
  }, [activeFile, pendingHighlight]);

  const handleEditorMount = (editor, monaco) => {
    editorRef.current = editor;
    window.monaco = monaco;
    if (pendingHighlight && activeFile && pendingHighlight.fileName === activeFile.path) {
      applyHighlight(pendingHighlight.lineStart, pendingHighlight.lineEnd);
      setPendingHighlight(null);
    }
  };

  const applyHighlight = (start, end) => {
    if (!editorRef.current || !window.monaco) return;
    decorationsRef.current = editorRef.current.deltaDecorations(
      decorationsRef.current,
      [
        {
          range: new window.monaco.Range(start, 1, end, 1),
          options: {
            isWholeLine: true,
            className: 'highlighted-code-line'
          }
        }
      ]
    );
    editorRef.current.revealLineInCenter(start);
  };

  const clearHighlight = () => {
    if (editorRef.current && window.monaco) {
      decorationsRef.current = editorRef.current.deltaDecorations(decorationsRef.current, []);
    }
  };

  const handleOpenFolder = async () => {
    try {
      const directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      const loadedFiles = [];

      async function readDirectory(dirHandle, currentPath = '') {
        for await (const entry of dirHandle.values()) {
          if (entry.kind === 'file') {
            if (entry.name.endsWith('.js') || entry.name.endsWith('.jsx') || entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') || entry.name.endsWith('.json') || entry.name.endsWith('.css')) {
               const file = await entry.getFile();
               const text = await file.text();
               loadedFiles.push({ 
                 name: entry.name, 
                 path: currentPath + entry.name, 
                 content: text, 
                 handle: entry,
                 isUnsaved: false 
               });
            }
          } else if (entry.kind === 'directory') {
            if (entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== 'dist') {
              await readDirectory(entry, currentPath + entry.name + '/');
            }
          }
        }
      }

      await readDirectory(directoryHandle);
      setFiles(loadedFiles);
      if (loadedFiles.length > 0) {
        setActiveFile(loadedFiles[0]);
      }
      clearNodes([]);
      setEdges([]);
      setStorySegments([]);
      setSelectedNodeId(null);
    } catch (e) {
      console.error("Folder selection cancelled or failed.", e);
    }
  };

  const handleAnalyzeFolder = async () => {
    if (files.length === 0) return alert("Please open a folder first!");
    setIsTranslating(true);
    clearHighlight();

    try {
      const flowData = await translateFolderToFlow(files);
      if (flowData.nodes && flowData.edges) {
        clearNodes(flowData.nodes);
        setEdges(flowData.edges);
        setStorySegments(flowData.storySegments || []);
        setSelectedNodeId(null);
      } else {
        alert("Received malformed data from AI.");
      }
    } catch (error) {
      console.error(error);
      alert("Translation failed: " + error.message);
    } finally {
      setIsTranslating(false);
    }
  };

  const handleAnalyzeSingleFile = async () => {
    if (!activeFile) return;
    setIsTranslating(true);
    clearHighlight();

    try {
      const flowData = await translateFolderToFlow([activeFile]);
      if (flowData.nodes && flowData.edges) {
        clearNodes(flowData.nodes);
        setEdges(flowData.edges);
        setStorySegments(flowData.storySegments || []);
        setSelectedNodeId(null);
      } else {
        alert("Received malformed data from AI.");
      }
    } catch (error) {
      console.error(error);
      alert("Translation failed: " + error.message);
    } finally {
      setIsTranslating(false);
    }
  };

  // Sync highlighting across all 3 views
  const handleSelection = (id, lineStart, lineEnd, fileName) => {
    setSelectedNodeId(id);
    
    // Scroll story to view if ref exists
    if (storyScrollRef.current) {
      const el = document.getElementById('story-seg-' + id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    if (fileName && lineStart && lineEnd) {
      if (activeFile && activeFile.path === fileName) {
        applyHighlight(lineStart, lineEnd);
      } else {
        const fileToOpen = files.find(f => f.path === fileName);
        if (fileToOpen) {
          setPendingHighlight({ fileName, lineStart, lineEnd });
          setActiveFile(fileToOpen);
        } else {
          console.warn(`File ${fileName} not found in loaded workspace.`);
        }
      }
    }
  };

  const handleNodeClick = (event, node) => {
    handleSelection(node.id, node.data.lineStart, node.data.lineEnd, node.data.fileName);
  };
  
  const handlePaneClick = () => {
    setSelectedNodeId(null);
  };

  // Edit logic for both Flow Nodes AND Story Segments
  const handleLabelChange = (id, newLabel) => {
    // 1. Update React Flow Node
    const newNodes = nodes.map(n => {
      if (n.id === id) {
        return { ...n, data: { ...n.data, label: newLabel, isDirty: true } };
      }
      return n;
    });
    setNodes(newNodes);

    // 2. Update Story Segment
    setStorySegments(prev => prev.map(seg => {
      if (seg.id === id) {
        return { ...seg, text: newLabel, isDirty: true };
      }
      return seg;
    }));
  };

  const handleImplementCode = async (idToImplement) => {
    const node = nodes.find(n => n.id === idToImplement);
    if (!node || !node.data.isDirty) return;

    setIsImplementing(true);
    try {
      const { originalCode, fileName, label } = node.data;
      
      let currentFiles = [...files];
      const fileIndex = currentFiles.findIndex(f => f.path === fileName);
      let fileContext = "";
      if (fileIndex !== -1) {
        fileContext = currentFiles[fileIndex].content;
      }
      
      const newCode = await translateFlowToCode(originalCode, label, fileContext);

      if (fileIndex !== -1) {
        const file = currentFiles[fileIndex];
        const { lineStart, lineEnd } = node.data;
        if (lineStart && lineEnd) {
          const lines = file.content.split('\n');
          file.content = [
            ...lines.slice(0, lineStart - 1),
            newCode,
            ...lines.slice(lineEnd),
          ].join('\n');
        } else {
          // Fallback: replace first occurrence if line numbers are unavailable
          file.content = file.content.replace(originalCode, newCode);
        }
        file.isUnsaved = true;
      }
      
      // Update nodes to remove dirty state
      const newNodes = nodes.map(n => {
        if (n.id === idToImplement) {
          return { ...n, data: { ...n.data, isDirty: false, originalCode: newCode } };
        }
        return n;
      });
      
      // Update story segments to remove dirty state
      setStorySegments(prev => prev.map(seg => {
        if (seg.id === idToImplement) {
          return { ...seg, isDirty: false, originalCode: newCode };
        }
        return seg;
      }));
      
      setFiles(currentFiles);
      if (activeFile && activeFile.path === fileName) {
        setActiveFile({ ...currentFiles[fileIndex] });
      }
      clearNodes(newNodes); 
      
    } catch (e) {
      console.error(e);
      alert("Failed to implement code: " + e.message);
    } finally {
      setIsImplementing(false);
    }
  };

  const handleSaveToDisk = async () => {
    const unsavedFiles = files.filter(f => f.isUnsaved);
    if (unsavedFiles.length === 0) return alert("No unsaved changes.");
    
    setIsSaving(true);
    try {
      for (const fileObj of unsavedFiles) {
        if (fileObj.handle) {
          const writable = await fileObj.handle.createWritable();
          await writable.write(fileObj.content);
          await writable.close();
        } else {
          console.warn(`File ${fileObj.path} lacks a handle. Could not save.`);
        }
      }
      
      const updatedFiles = files.map(f => ({ ...f, isUnsaved: false }));
      setFiles(updatedFiles);
      if (activeFile) {
        const newActive = updatedFiles.find(f => f.path === activeFile.path);
        if (newActive) setActiveFile(newActive);
      }
      alert("Changes saved to disk successfully!");
    } catch (e) {
      console.error(e);
      alert("Failed to save to disk: " + e.message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleEditorChange = useCallback((value) => {
    if (!activeFile) return;
    const path = activeFile.path;
    setFiles(prev => prev.map(f => f.path === path ? { ...f, content: value, isUnsaved: true } : f));
    setActiveFile(prev => prev ? { ...prev, content: value, isUnsaved: true } : prev);
  }, [activeFile]);

  const selectedNode = nodes.find(n => n.id === selectedNodeId);
  const hasUnsavedFiles = files.some(f => f.isUnsaved);

  return (
    <div className="app-container">
      <header className="glass-header">
        <h1>CodeEasel</h1>
        <div className="pane-toggles">
          <button className={`toggle-btn ${panes.explorer ? 'active' : ''}`} onClick={() => togglePane('explorer')}>Explorer</button>
          <button className={`toggle-btn ${panes.code ? 'active' : ''}`} onClick={() => togglePane('code')}>Code</button>
          <button className={`toggle-btn ${panes.flow ? 'active' : ''}`} onClick={() => togglePane('flow')}>Visual Flow</button>
          <button className={`toggle-btn ${panes.story ? 'active' : ''}`} onClick={() => togglePane('story')}>Narrative Story</button>
        </div>
        
        <div className="header-actions">
          <button className="secondary-btn" onClick={handleOpenFolder}>
            📁 Open Folder
          </button>
          <button 
            className="translate-btn" 
            onClick={handleAnalyzeFolder} 
            disabled={isTranslating || files.length === 0}
          >
            {isTranslating ? 'Analyzing Folder...' : 'Analyze Folder'}
          </button>
          <button 
            className="apply-btn" 
            onClick={handleSaveToDisk} 
            disabled={!hasUnsavedFiles || isSaving}
            style={{ 
              backgroundColor: hasUnsavedFiles ? '#22c55e' : 'rgba(255,255,255,0.1)',
              color: hasUnsavedFiles ? '#fff' : 'var(--text-muted)'
            }}
          >
            {isSaving ? 'Saving...' : '💾 Save to Disk'}
          </button>
        </div>
      </header>
      
      <main className="main-layout">
        {/* PANE 1: EXPLORER */}
        {panes.explorer && (
          <aside className="sidebar resizable-pane">
            <div className="pane-header" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <h3>Explorer</h3>
              <button className="close-btn" onClick={() => togglePane('explorer')}>✕</button>
            </div>
            {files.length === 0 ? (
              <div className="empty-sidebar">No folder loaded</div>
            ) : (
              <div className="file-tree-container">
                <ul className="file-tree-root">
                  {Object.values(fileTree.children).map(child => (
                    <FileTreeNode 
                      key={child.path} 
                      node={child} 
                      level={0} 
                      activeFile={activeFile} 
                      onFileSelect={(f) => { clearHighlight(); setActiveFile(f); }}
                    />
                  ))}
                </ul>
              </div>
            )}
          </aside>
        )}

        {/* PANE 2: CODE */}
        {panes.code && (
          <section className="pane code-pane resizable-pane">
            <div className="pane-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>{activeFile ? activeFile.path : 'No File Selected'} {activeFile && activeFile.isUnsaved && <span className="unsaved-dot">•</span>}</h2>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button 
                  className="translate-btn" 
                  onClick={handleAnalyzeSingleFile} 
                  disabled={isTranslating || !activeFile || (activeFile && activeFile.isUnsaved)}
                  title={activeFile && activeFile.isUnsaved ? "Save to disk before analyzing" : "Analyze this file"}
                  style={{ padding: '0.4rem 0.8rem', fontSize: '0.75rem' }}
                >
                  {isTranslating ? 'Translating...' : 'Translate File'}
                </button>
                <button className="close-btn" onClick={() => togglePane('code')}>✕</button>
              </div>
            </div>
            <div className="editor-wrapper">
              <Editor
                height="100%"
                defaultLanguage={activeFile && activeFile.name.endsWith('.css') ? 'css' : activeFile && activeFile.name.endsWith('.json') ? 'json' : 'javascript'}
                theme="vs-dark"
                value={activeFile ? activeFile.content : '// Open a folder to begin'}
                onChange={handleEditorChange}
                onMount={handleEditorMount}
                options={{
                  minimap: { enabled: false },
                  fontSize: 14,
                  fontFamily: 'Fira Code, monospace',
                  wordWrap: 'on',
                  scrollBeyondLastLine: false,
                  smoothScrolling: true,
                  padding: { top: 16 }
                }}
              />
            </div>
          </section>
        )}

        {/* PANE 3: VISUAL FLOW */}
        {panes.flow && (
          <section className="pane visual-pane resizable-pane" style={{ position: 'relative' }}>
            <div className="pane-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>System Flow Map</h2>
              <button className="close-btn" onClick={() => togglePane('flow')}>✕</button>
            </div>
            <div className="react-flow-wrapper">
              <ReactFlow 
                nodes={nodes} 
                edges={edges}
                onNodeClick={handleNodeClick}
                onPaneClick={handlePaneClick}
                fitView
                className="dark-theme-flow"
              >
                <Background color="#555" gap={16} />
                <Controls />
                <MiniMap nodeStrokeColor="#a78bfa" nodeColor="#1e293b" maskColor="rgba(0,0,0,0.2)" />
              </ReactFlow>
            </div>
            
            {/* Flow Properties Panel (Only shows if Story Pane is closed) */}
            {selectedNode && !panes.story && (
              <div className="properties-panel">
                <h3>Node Properties</h3>
                <div className="prop-group">
                  <label>Logic Description</label>
                  <textarea 
                    value={selectedNode.data.label} 
                    onChange={(e) => handleLabelChange(selectedNode.id, e.target.value)}
                    rows={4}
                  />
                </div>
                <button 
                  className="translate-btn" 
                  style={{ marginTop: '0.5rem', width: '100%', backgroundColor: selectedNode.data.isDirty ? '#38bdf8' : 'rgba(255,255,255,0.1)' }}
                  onClick={() => handleImplementCode(selectedNode.id)}
                  disabled={!selectedNode.data.isDirty || isImplementing}
                >
                  {isImplementing ? 'Implementing...' : '⚡ Implement Code'}
                </button>
              </div>
            )}
          </section>
        )}
        
        {/* PANE 4: NARRATIVE STORY */}
        {panes.story && (
          <section className="pane story-pane resizable-pane">
            <div className="pane-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>Narrative Story</h2>
              <button className="close-btn" onClick={() => togglePane('story')}>✕</button>
            </div>
            <div className="story-content" ref={storyScrollRef}>
              {storySegments.length === 0 ? (
                <div className="empty-story">Analyze a folder or file to generate the narrative story.</div>
              ) : (
                storySegments.map(segment => (
                  <div 
                    key={segment.id} 
                    id={`story-seg-${segment.id}`}
                    className={`story-segment ${selectedNodeId === segment.id ? 'active-story' : ''}`}
                    onClick={() => handleSelection(segment.id, segment.lineStart, segment.lineEnd, segment.fileName)}
                  >
                    <textarea 
                      className="story-textarea"
                      value={segment.text}
                      onChange={(e) => handleLabelChange(segment.id, e.target.value)}
                    />
                    {segment.isDirty && (
                      <button 
                        className="story-implement-btn"
                        onClick={(e) => { e.stopPropagation(); handleImplementCode(segment.id); }}
                        disabled={isImplementing}
                      >
                        ⚡ Implement Edit
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
