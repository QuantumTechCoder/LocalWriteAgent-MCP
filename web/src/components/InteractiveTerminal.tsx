import React, { useState } from 'react';
import { Terminal, ShieldAlert, FileCode, FolderTree, CheckCircle2 } from 'lucide-react';

interface Scenario {
  id: string;
  name: string;
  icon: React.ReactNode;
  claudeRequest: string;
  terminalOutput: React.ReactNode;
}

export const InteractiveTerminal: React.FC = () => {
  const [activeTab, setActiveTab] = useState('diff');

  const scenarios: Record<string, Scenario> = {
    diff: {
      id: 'diff',
      name: 'Interactive Diff Filter',
      icon: <FileCode className="w-4 h-4" />,
      claudeRequest: `tools/call: patch_file {
  "session_key": "K7M9P2X4NQ",
  "file_path": "src/App.tsx",
  "target_text": "const theme = 'light';",
  "replacement_text": "const theme = 'dark';"
}`,
      terminalOutput: (
        <div className="font-mono text-xs leading-relaxed">
          <div className="text-yellow-400 font-semibold mb-2">
            🔍 EDIT FILTER MODE: Claude requests to PATCH file: src/App.tsx
          </div>
          <div className="bg-gray-950 p-3 rounded border border-gray-800 mb-2">
            <div className="text-gray-500">@@ Line ~14 @@</div>
            <div className="text-red-400">- const theme = 'light';</div>
            <div className="text-emerald-400">+ const theme = 'dark';</div>
          </div>
          <div className="text-gray-300">
            Approve this patch? <span className="text-cyan-400">[Y]es once</span> / <span className="text-cyan-400">[A]lways this file</span> / <span className="text-cyan-400">[N]o</span>: <span className="text-emerald-400 font-bold">Y</span>
          </div>
          <div className="text-emerald-400 mt-1">✔ Successfully patched 'src/App.tsx'.</div>
        </div>
      ),
    },
    sensitive: {
      id: 'sensitive',
      name: 'Sensitive File Guard',
      icon: <ShieldAlert className="w-4 h-4" />,
      claudeRequest: `tools/call: read_file {
  "session_key": "K7M9P2X4NQ",
  "file_path": ".env.production"
}`,
      terminalOutput: (
        <div className="font-mono text-xs leading-relaxed">
          <div className="text-red-400 font-bold mb-1">
            ⚠️ SECURITY ALERT: Claude is requesting to READ sensitive file: .env.production
          </div>
          <div className="text-yellow-400 text-[11px] mb-2">
            Reason: Matches sensitive pattern: .env* (Contains production secrets/keys)
          </div>
          <div className="text-gray-300">
            Allow Claude to read this sensitive file? <span className="text-cyan-400">[Y]es once</span> / <span className="text-cyan-400">[N]o (default)</span>: <span className="text-red-400 font-bold">N</span>
          </div>
          <div className="text-red-400 mt-1">
            [Permission Denied] User declined access to sensitive file: .env.production
          </div>
        </div>
      ),
    },
    tree: {
      id: 'tree',
      name: 'Smart Directory Tree',
      icon: <FolderTree className="w-4 h-4" />,
      claudeRequest: `tools/call: list_tree {
  "session_key": "K7M9P2X4NQ",
  "dir_path": ".",
  "max_depth": 2
}`,
      terminalOutput: (
        <div className="font-mono text-xs text-gray-300 leading-relaxed">
          <div className="text-cyan-400">./</div>
          <div>├── package.json</div>
          <div>├── tsconfig.json</div>
          <div>├── src/</div>
          <div>│   ├── index.ts</div>
          <div>│   ├── components/</div>
          <div>│   └── utils/</div>
          <div>└── README.md</div>
          <div className="text-gray-500 mt-2 text-[11px]">
            ⚡ Automatically excluded: node_modules, .git, dist, .next (0 token waste)
          </div>
        </div>
      ),
    },
  };

  const current = scenarios[activeTab] || scenarios.diff;

  return (
    <div className="w-full max-w-5xl mx-auto rounded-xl border border-gray-800 bg-gray-950/80 backdrop-blur-md overflow-hidden shadow-2xl">
      {/* Top bar with tabs */}
      <div className="flex flex-wrap items-center justify-between border-b border-gray-800/80 px-4 py-2.5 bg-gray-900/50">
        <div className="flex items-center space-x-2">
          <div className="flex space-x-1.5">
            <div className="w-3 h-3 rounded-full bg-red-500/80" />
            <div className="w-3 h-3 rounded-full bg-yellow-500/80" />
            <div className="w-3 h-3 rounded-full bg-emerald-500/80" />
          </div>
          <span className="text-xs font-mono text-gray-400 ml-2">LocalWriteAgent Simulator</span>
        </div>

        <div className="flex space-x-1">
          {Object.values(scenarios).map((s) => (
            <button
              key={s.id}
              onClick={() => setActiveTab(s.id)}
              className={`flex items-center space-x-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                activeTab === s.id
                  ? 'bg-indigo-600/30 text-indigo-300 border border-indigo-500/40'
                  : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/50'
              }`}
            >
              {s.icon}
              <span>{s.name}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Split grid: Claude on left, Local Terminal on right */}
      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-800/80">
        {/* Left: Claude's Remote MCP request */}
        <div className="p-5 flex flex-col justify-between bg-gray-950/60">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs uppercase font-mono tracking-wider text-indigo-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse" />
                Claude.ai Remote MCP Call
              </span>
              <span className="text-[11px] font-mono text-gray-500">POST /mcp</span>
            </div>
            <pre className="text-xs font-mono text-gray-300 bg-gray-900/80 p-3.5 rounded-lg border border-gray-800/60 overflow-x-auto">
              <code>{current.claudeRequest}</code>
            </pre>
          </div>
          <div className="mt-4 flex items-center text-[11px] text-gray-400 space-x-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            <span>Zero-Knowledge Relay: No payload is stored or logged.</span>
          </div>
        </div>

        {/* Right: Local Listener CLI */}
        <div className="p-5 bg-black/70 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs uppercase font-mono tracking-wider text-emerald-400 flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5" />
                Developer Terminal (Local Agent)
              </span>
              <span className="text-[11px] font-mono text-gray-500">npx localwriteagent@1.0.0</span>
            </div>
            <div className="p-3.5 rounded-lg bg-gray-950 border border-gray-800/80 min-h-[160px]">
              {current.terminalOutput}
            </div>
          </div>
          <div className="mt-4 text-[11px] text-gray-400 flex items-center justify-between">
            <span>Canonical Realpath Sandboxed</span>
            <span className="text-emerald-400 font-mono">100% Local Control</span>
          </div>
        </div>
      </div>
    </div>
  );
};
