import React, { useState } from 'react';
import {
  ShieldCheck,
  Zap,
  Lock,
  GitPullRequest,
  Check,
  Copy,
  ExternalLink,
  Radio,
  FileCode2,
} from 'lucide-react';
import { TunnelCanvas } from './components/TunnelCanvas';
import { InteractiveTerminal } from './components/InteractiveTerminal';

export const App: React.FC = () => {
  const [copied, setCopied] = useState(false);

  const copyCommand = () => {
    navigator.clipboard.writeText('node agent/dist/index.js --filter');
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen bg-[#030712] text-gray-100 flex flex-col selection:bg-indigo-500/30 selection:text-indigo-200">
      {/* Top Navbar */}
      <header className="sticky top-0 z-50 border-b border-gray-800/80 bg-gray-950/70 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 font-bold text-sm shadow-inner">
              LW
            </div>
            <span className="font-semibold text-sm tracking-tight text-white">LocalWriteAgent-MCP</span>
          </div>

          <div className="flex items-center space-x-4">
            <div className="hidden sm:flex items-center space-x-2 text-xs font-mono text-gray-400 bg-gray-900/60 px-3 py-1.5 rounded-full border border-gray-800">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Relay: Online</span>
            </div>

            <a
              href="https://github.com/QuantumTechCoder/LocalWriteAgent-MCP"
              target="_blank"
              rel="noreferrer"
              className="flex items-center space-x-1.5 text-xs text-gray-300 hover:text-white px-3 py-1.5 rounded-lg border border-gray-800 hover:border-gray-700 bg-gray-900/40 transition-colors"
            >
              <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"/>
              </svg>
              <span>GitHub</span>
            </a>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative pt-24 pb-20 px-4 sm:px-6 lg:px-8 overflow-hidden">
        {/* Subtle Three.js tunnel canvas */}
        <TunnelCanvas />

        {/* Ambient radial glow */}
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[350px] bg-indigo-600/10 blur-[130px] rounded-full pointer-events-none" />

        <div className="relative z-10 max-w-4xl mx-auto text-center">
          <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full border border-indigo-500/30 bg-indigo-950/40 text-indigo-300 text-xs font-medium mb-6">
            <span className="flex h-2 w-2 rounded-full bg-indigo-400" />
            <span>Remote MCP Over Streamable HTTP</span>
          </div>

          <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-white leading-[1.15]">
            Connect Claude to your codebase.{' '}
            <span className="bg-gradient-to-r from-indigo-400 via-sky-400 to-emerald-400 bg-clip-text text-transparent">
              Zero cloud exposure.
            </span>
          </h1>

          <p className="mt-6 text-lg sm:text-xl text-gray-400 max-w-2xl mx-auto font-normal leading-relaxed">
            A zero-knowledge bridge connecting <code className="text-gray-200 bg-gray-900 px-1.5 py-0.5 rounded text-sm">claude.ai</code> to your local filesystem. Strictly sandboxed, token-efficient patch editing, and interactive diff approvals.
          </p>

          {/* Quick Copy Command */}
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
            <div className="flex items-center bg-gray-950 border border-gray-800 rounded-lg px-4 py-2.5 font-mono text-sm text-gray-300 w-full sm:w-auto shadow-lg">
              <span className="text-gray-500 mr-2">$</span>
              <span>node agent/dist/index.js --filter</span>
              <button
                onClick={copyCommand}
                className="ml-4 text-gray-400 hover:text-white transition-colors"
                title="Copy to clipboard"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>

            <a
              href="https://github.com/QuantumTechCoder/LocalWriteAgent-MCP"
              target="_blank"
              rel="noreferrer"
              className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-sm transition-colors flex items-center justify-center space-x-2 shadow-lg shadow-indigo-600/20"
            >
              <span>Explore Repository</span>
              <ExternalLink className="w-4 h-4" />
            </a>
          </div>
        </div>

        {/* Live Interactive Terminal Simulator */}
        <div className="relative z-10 mt-16">
          <InteractiveTerminal />
        </div>
      </section>

      {/* Feature Grid */}
      <section className="py-20 border-t border-gray-900 bg-gray-950/40 relative">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-16">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Engineered for absolute local safety
            </h2>
            <p className="mt-3 text-gray-400 text-sm sm:text-base">
              Remote AI models shouldn't have unmonitored write access to your machine. LocalWriteAgent guarantees complete developer agency.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-indigo-600/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400 mb-4">
                <Lock className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Zero-Knowledge Relay</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                Relay endpoints act strictly as in-memory brokers. File contents, code diffs, and codebase hierarchies are never logged or stored.
              </p>
            </div>

            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-emerald-600/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mb-4">
                <GitPullRequest className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Interactive Diff Filter</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                Review color-coded unified diff previews in your terminal before any file modification, patch, or deletion is committed.
              </p>
            </div>

            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-red-600/10 border border-red-500/30 flex items-center justify-center text-red-400 mb-4">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Sensitive File Guard</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                Protects <code className="text-xs bg-gray-800 px-1 py-0.5 rounded">.env*</code>, private keys, SSH files, and cloud credentials from unauthorized reads, even inside project directories.
              </p>
            </div>

            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-sky-600/10 border border-sky-500/30 flex items-center justify-center text-sky-400 mb-4">
                <FileCode2 className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Token-Efficient Patching</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                Uses exact string search-and-replace rather than rewriting multi-megabyte files, drastically saving LLM context tokens and latency.
              </p>
            </div>

            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-yellow-600/10 border border-yellow-500/30 flex items-center justify-center text-yellow-400 mb-4">
                <Zap className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Auto-Healing Heartbeat</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                25-second WebSocket ping cycles maintain live tunnels across load balancers, with exponential backoff reconnect keeping session keys.
              </p>
            </div>

            <div className="p-6 rounded-xl border border-gray-800/80 bg-gray-900/30 hover:border-gray-700/80 transition-colors">
              <div className="w-10 h-10 rounded-lg bg-purple-600/10 border border-purple-500/30 flex items-center justify-center text-purple-400 mb-4">
                <Radio className="w-5 h-5" />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">Active RAM Garbage Collection</h3>
              <p className="text-sm text-gray-400 leading-relaxed">
                Bounded in-memory ring buffers with automatic garbage collection sweeps when idle prevent memory accumulation in container hosts.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Tools Overview Table */}
      <section className="py-20 border-t border-gray-900 bg-[#030712]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-12">
            <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Standard MCP Tools
            </h2>
            <p className="mt-2 text-sm text-gray-400">
              Six core tools exposed over Streamable HTTP for Claude.ai
            </p>
          </div>

          <div className="border border-gray-800 rounded-xl overflow-hidden bg-gray-950/50">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="border-b border-gray-800 bg-gray-900/60 font-mono text-gray-400">
                <tr>
                  <th className="px-5 py-3 font-semibold">Tool</th>
                  <th className="px-5 py-3 font-semibold">Parameters</th>
                  <th className="px-5 py-3 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/60 font-mono text-gray-300">
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">list_tree</td>
                  <td className="px-5 py-3.5 text-gray-400">dir_path?, max_depth?</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Tree view skipping heavy vendor folders (node_modules, .git, dist)</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">read_file</td>
                  <td className="px-5 py-3.5 text-gray-400">file_path, start_line?, end_line?</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Reads text with optional 1-indexed line range slicing</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">write_file</td>
                  <td className="px-5 py-3.5 text-gray-400">file_path, content</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Creates or overwrites files (creates parent directories if needed)</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">patch_file</td>
                  <td className="px-5 py-3.5 text-gray-400">file_path, target_text, replacement_text</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Token-efficient search-and-replace edit for large files</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">delete_file</td>
                  <td className="px-5 py-3.5 text-gray-400">file_path</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Safely removes a file with confirmation</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 text-indigo-400 font-semibold">request_folder_access</td>
                  <td className="px-5 py-3.5 text-gray-400">folder_path, access_type, reason</td>
                  <td className="px-5 py-3.5 text-gray-300 font-sans">Explicit developer prompt for external folder access</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-auto border-t border-gray-900 bg-gray-950 py-10 px-4 sm:px-6 lg:px-8 text-center text-xs text-gray-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <p>© 2026 LocalWriteAgent-MCP. Released under the MIT License.</p>
          <div className="flex items-center space-x-6">
            <a
              href="https://github.com/QuantumTechCoder/LocalWriteAgent-MCP"
              target="_blank"
              rel="noreferrer"
              className="hover:text-gray-300 transition-colors"
            >
              GitHub Repository
            </a>
            <a
              href="https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/blob/main/SECURITY.md"
              target="_blank"
              rel="noreferrer"
              className="hover:text-gray-300 transition-colors"
            >
              Security Policy
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;
