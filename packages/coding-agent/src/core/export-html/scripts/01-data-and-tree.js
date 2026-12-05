
      // ============================================================
      // DATA LOADING
      // ============================================================

      const base64 = document.getElementById('session-data').textContent;
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      const { header, entries, leafId: defaultLeafId, systemPrompt, tools, renderedTools } = data;

      // ============================================================
      // URL PARAMETER HANDLING
      // ============================================================

      // Parse URL parameters for deep linking: leafId and targetId
      // Check for injected params (when loaded in iframe via srcdoc) or use window.location
      const injectedParams = document.querySelector('meta[name="nycode-url-params"]');
      const searchString = injectedParams ? injectedParams.content : window.location.search.substring(1);
      const urlParams = new URLSearchParams(searchString);
      const urlLeafId = urlParams.get('leafId');
      const urlTargetId = urlParams.get('targetId');
      // Use URL leafId if provided, otherwise fall back to session default
      const leafId = urlLeafId || defaultLeafId;

      // ============================================================
      // DATA STRUCTURES
      // ============================================================

      // Entry lookup by ID
      const byId = new Map();
      for (const entry of entries) {
        byId.set(entry.id, entry);
      }

      // Tool call lookup (toolCallId -> {name, arguments})
      const toolCallMap = new Map();
      for (const entry of entries) {
        if (entry.type === 'message' && entry.message.role === 'assistant') {
          const content = entry.message.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block.type === 'toolCall') {
                toolCallMap.set(block.id, { name: block.name, arguments: block.arguments });
              }
            }
          }
        }
      }

      // Label lookup (entryId -> label string)
      // Labels are stored in 'label' entries that reference their target via targetId
      const labelMap = new Map();
      for (const entry of entries) {
        if (entry.type === 'label' && entry.targetId && entry.label) {
          labelMap.set(entry.targetId, entry.label);
        }
      }

      // ============================================================
      // TREE DATA PREPARATION (no DOM, pure data)
      // ============================================================

      /**
       * Build tree structure from flat entries.
       * Returns array of root nodes, each with { entry, children, label }.
       */
      function buildTree() {
        const nodeMap = new Map();
        const roots = [];

        // Create nodes
        for (const entry of entries) {
          nodeMap.set(entry.id, {
            entry,
            children: [],
            label: labelMap.get(entry.id)
          });
        }

        // Break any cyclic parentId chains before attaching children
        const brokenParentIds = new Set();
        const visitState = new Map();
        for (const id of nodeMap.keys()) {
          if (visitState.has(id)) continue;
          const chain = [];
          let currId = id;
          while (currId !== null && currId !== undefined && nodeMap.has(currId)) {
            const state = visitState.get(currId);
            if (state === 2) break;
            if (state === 1) {
              const cycleBreaker = chain[chain.length - 1];
              if (cycleBreaker !== undefined) brokenParentIds.add(cycleBreaker);
              break;
            }
            visitState.set(currId, 1);
            chain.push(currId);
            const nextParentId = nodeMap.get(currId).entry.parentId;
            if (nextParentId === currId) {
              brokenParentIds.add(currId);
              break;
            }
            currId = nextParentId;
          }
          for (const visitedId of chain) {
            visitState.set(visitedId, 2);
          }
        }

        // Build parent-child relationships
        for (const node of nodeMap.values()) {
          const entry = node.entry;
          if (entry.parentId === null || entry.parentId === undefined || entry.parentId === entry.id || brokenParentIds.has(entry.id)) {
            roots.push(node);
          } else {
            const parent = nodeMap.get(entry.parentId);
            if (parent) {
              parent.children.push(node);
            } else {
              roots.push(node);
            }
          }
        }

        // Sort children by timestamp. Iterative: long sessions form chains deeper than the JS call stack.
        for (const node of nodeMap.values()) {
          node.children.sort((a, b) =>
            new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime()
          );
        }

        return roots;
      }

      /**
       * Build set of entry IDs on path from root to target.
       */
      function buildActivePathIds(targetId) {
        const ids = new Set();
        let current = byId.get(targetId);
        while (current && !ids.has(current.id)) {
          ids.add(current.id);
          // Stop if no parent or self-referencing (root)
          if (!current.parentId || current.parentId === current.id) {
            break;
          }
          current = byId.get(current.parentId);
        }
        return ids;
      }

      /**
       * Get array of entries from root to target (the conversation path).
       */
      function getPath(targetId) {
        const path = [];
        const visited = new Set();
        let current = byId.get(targetId);
        while (current && !visited.has(current.id)) {
          visited.add(current.id);
          path.push(current);
          // Stop if no parent or self-referencing (root)
          if (!current.parentId || current.parentId === current.id) {
            break;
          }
          current = byId.get(current.parentId);
        }
        return path.reverse();
      }

      // Tree node lookup for finding leaves
      let treeNodeMap = null;

      /**
       * Find the newest leaf node reachable from a given node.
       * This allows clicking any node in a branch to show the full branch.
       * Children are sorted by timestamp, so the newest is always last.
       */
      function findNewestLeaf(nodeId) {
        // Build tree node map lazily
        if (!treeNodeMap) {
          treeNodeMap = new Map();
          const stack = [...buildTree()];
          while (stack.length > 0) {
            const node = stack.pop();
            if (treeNodeMap.has(node.entry.id)) continue;
            treeNodeMap.set(node.entry.id, node);
            for (const child of node.children) stack.push(child);
          }
        }

        const node = treeNodeMap.get(nodeId);
        if (!node) return nodeId;

        // Follow the newest (last) child at each level
        const visited = new Set([node.entry.id]);
        let current = node;
        while (current.children.length > 0) {
          const next = current.children[current.children.length - 1];
          if (visited.has(next.entry.id)) break;
          visited.add(next.entry.id);
          current = next;
        }
        return current.entry.id;
      }

      /**
       * Flatten tree into list with indentation and connector info.
       * Returns array of { node, indent, showConnector, isLast, gutters, isVirtualRootChild, multipleRoots }.
       * Matches tree-selector.ts logic exactly.
       */
      function flattenTree(roots, activePathIds) {
        const result = [];
        const multipleRoots = roots.length > 1;

        // Mark which subtrees contain the active leaf
        // Iterative post-order: long sessions form chains deeper than the JS call stack.
        const containsActive = new Map();
        const postOrder = [];
        const seenPending = new Set();
        const pending = [...roots];
        while (pending.length > 0) {
          const node = pending.pop();
          if (seenPending.has(node)) continue;
          seenPending.add(node);
          postOrder.push(node);
          for (const child of node.children) pending.push(child);
        }
        for (let i = postOrder.length - 1; i >= 0; i--) {
          const node = postOrder[i];
          containsActive.set(
            node,
            activePathIds.has(node.entry.id) || node.children.some(child => containsActive.get(child))
          );
        }

        // Stack: [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild]
        const stack = [];
        const seenFlatten = new Set();

        // Add roots (prioritize branch containing active leaf)
        const orderedRoots = [...roots].sort((a, b) =>
          Number(containsActive.get(b)) - Number(containsActive.get(a))
        );
        for (let i = orderedRoots.length - 1; i >= 0; i--) {
          const isLast = i === orderedRoots.length - 1;
          stack.push([orderedRoots[i], multipleRoots ? 1 : 0, multipleRoots, multipleRoots, isLast, [], multipleRoots]);
        }

        while (stack.length > 0) {
          const [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = stack.pop();
          if (seenFlatten.has(node)) continue;
          seenFlatten.add(node);

          result.push({ node, indent, showConnector, isLast, gutters, isVirtualRootChild, multipleRoots });

          const children = node.children;
          const multipleChildren = children.length > 1;

          // Order children (active branch first)
          const orderedChildren = [...children].sort((a, b) =>
            Number(containsActive.get(b)) - Number(containsActive.get(a))
          );

          // Calculate child indent (matches tree-selector.ts)
          let childIndent;
          if (multipleChildren) {
            // Parent branches: children get +1
            childIndent = indent + 1;
          } else if (justBranched && indent > 0) {
            // First generation after a branch: +1 for visual grouping
            childIndent = indent + 1;
          } else {
            // Single-child chain: stay flat
            childIndent = indent;
          }

          // Build gutters for children
          const connectorDisplayed = showConnector && !isVirtualRootChild;
          const currentDisplayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
          const connectorPosition = Math.max(0, currentDisplayIndent - 1);
          const childGutters = connectorDisplayed
            ? [...gutters, { position: connectorPosition, show: !isLast }]
            : gutters;

          // Add children in reverse order for stack
          for (let i = orderedChildren.length - 1; i >= 0; i--) {
            const childIsLast = i === orderedChildren.length - 1;
            stack.push([orderedChildren[i], childIndent, multipleChildren, multipleChildren, childIsLast, childGutters, false]);
          }
        }

        return result;
      }

      /**
       * Build ASCII prefix string for tree node.
       */
      function buildTreePrefix(flatNode) {
        const { indent, showConnector, isLast, gutters, isVirtualRootChild, multipleRoots } = flatNode;
        const displayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
        const connector = showConnector && !isVirtualRootChild ? (isLast ? '└─ ' : '├─ ') : '';
        const connectorPosition = connector ? displayIndent - 1 : -1;

        const totalChars = displayIndent * 3;
        const prefixChars = [];
        for (let i = 0; i < totalChars; i++) {
          const level = Math.floor(i / 3);
          const posInLevel = i % 3;

          const gutter = gutters.find(g => g.position === level);
          if (gutter) {
            prefixChars.push(posInLevel === 0 ? (gutter.show ? '│' : ' ') : ' ');
          } else if (connector && level === connectorPosition) {
            if (posInLevel === 0) {
              prefixChars.push(isLast ? '└' : '├');
            } else if (posInLevel === 1) {
              prefixChars.push('─');
            } else {
              prefixChars.push(' ');
            }
          } else {
            prefixChars.push(' ');
          }
        }
        return prefixChars.join('');
      }

      // ============================================================
      // FILTERING (pure data)
      // ============================================================

      let filterMode = 'default';
      let searchQuery = '';

      function hasTextContent(content) {
        if (typeof content === 'string') return content.trim().length > 0;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c.type === 'text' && c.text && c.text.trim().length > 0) return true;
          }
        }
        return false;
      }

      function extractContent(content) {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
          return content
            .filter(c => c.type === 'text' && c.text)
            .map(c => c.text)
            .join('');
        }
        return '';
      }

      // ============================================================
      // SYSTEM MESSAGES (pure data)
      // ============================================================

      function systemContentText(content) {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) {
          return content.filter(c => c.type === 'text' && c.text).map(c => c.text).join('\n');
        }
        return '';
      }

      /** Full prompt text of a system message, mirroring getSystemMessageText() in nycode-ai. */
      function getSystemMessageText(msg) {
        const parts = [systemContentText(msg.content)];
        for (const value of Object.values(msg.sections || {})) {
          if (value !== null) parts.push(value);
        }
        return parts.filter(part => part.length > 0).join('\n\n');
      }

      /** Text of a later system message, mirroring renderSystemMessageUpdate() in nycode-ai. */
      function renderSystemMessageUpdate(msg) {
        const parts = [];
        const text = systemContentText(msg.content);
        if (text.length > 0) parts.push(text);
        for (const [name, value] of Object.entries(msg.sections || {})) {
          const note = msg.sectionUpdates && msg.sectionUpdates[name];
          if (value === null) parts.push(`Removed system prompt section "${name}".`);
          else if (note === undefined) parts.push(`Updated system prompt section "${name}":\n\n${value}`);
          // A note describes the change; the model still holds the section as it last saw it.
          else parts.push(`Changes to system prompt section "${name}" (apply them to the section as you last saw it):\n\n${note}`);
        }
        return parts.join('\n\n');
      }

      function carriesSystemState(entry) {
        return (entry.type === 'message' && entry.message.role === 'system') ||
          (entry.type === 'compaction' && entry.systemMessage);
      }

      /**
       * Whether a system entry starts the prompt on its branch. Later system entries
       * patch the prompt, so they render as updates instead of a full prompt.
       */
      function isLeadingSystemEntry(entry) {
        const visited = new Set([entry.id]);
        let current = entry.parentId && entry.parentId !== entry.id ? byId.get(entry.parentId) : undefined;
        while (current && !visited.has(current.id)) {
          visited.add(current.id);
          if (carriesSystemState(current)) return false;
          if (!current.parentId || current.parentId === current.id) break;
          current = byId.get(current.parentId);
        }
        return true;
      }

      /** Short description of what a later system message changes, e.g. "project_context, -rules, tools +bash". */
      function describeSystemUpdate(msg) {
        const parts = [];
        if (systemContentText(msg.content).length > 0) parts.push('instructions');
        for (const [name, value] of Object.entries(msg.sections || {})) {
          parts.push(value === null ? `-${name}` : name);
        }
        const toolChanges = [
          ...(msg.toolsAdded || []).map(t => `+${t.name}`),
          ...(msg.toolsRemoved || []).map(t => `-${t.name}`),
        ];
        if (toolChanges.length > 0) parts.push(`tools ${toolChanges.join(' ')}`);
        return parts.join(', ');
      }

      const hasSystemEntries = entries.some(entry => entry.type === 'message' && entry.message.role === 'system');

      /**
       * Parse a skill block from message text.
       * Returns null if the text doesn't contain a skill block.
       * Matches the format: <skill name="..." location="...">\n...\n</skill>\n\nuser message
       */
      function parseSkillBlock(text) {
        const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
        if (!match) return null;
        return {
          name: match[1],
          location: match[2],
          content: match[3],
          userMessage: match[4]?.trim() || undefined,
        };
      }

      function getSearchableText(entry, label) {
        const parts = [];
        if (label) parts.push(label);

        switch (entry.type) {
          case 'message': {
            const msg = entry.message;
            parts.push(msg.role);
            if (msg.role === 'system') {
              parts.push(isLeadingSystemEntry(entry) ? 'system prompt' : 'system update');
              parts.push(getSystemMessageText(msg));
              for (const name of Object.keys(msg.sections || {})) parts.push(name);
              for (const tool of [...(msg.toolsAdded || []), ...(msg.toolsRemoved || [])]) parts.push(tool.name);
              break;
            }
            if (msg.content) parts.push(extractContent(msg.content));
            if (msg.role === 'bashExecution' && msg.command) parts.push(msg.command);
            break;
          }
          case 'custom_message':
            parts.push(entry.customType);
            parts.push(typeof entry.content === 'string' ? entry.content : extractContent(entry.content));
            break;
          case 'compaction':
            parts.push('compaction');
            break;
          case 'branch_summary':
            parts.push('branch summary', entry.summary);
            break;
          case 'model_change':
            parts.push('model', entry.modelId);
            break;
          case 'thinking_level_change':
            parts.push('thinking', entry.thinkingLevel);
            break;
          case 'context_edit':
            parts.push('context edit', entry.replacement === null ? 'omit' : 'replace', entry.targetId);
            break;
        }

        return parts.join(' ').toLowerCase();
      }

      /**
       * Filter flat nodes based on current filterMode and searchQuery.
       */
      function filterNodes(flatNodes, currentLeafId) {
        const searchTokens = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);

        const filtered = flatNodes.filter(flatNode => {
          const entry = flatNode.node.entry;
          const label = flatNode.node.label;
          const isCurrentLeaf = entry.id === currentLeafId;

          // Always show current leaf
          if (isCurrentLeaf) return true;

          // Hide assistant messages with only tool calls (no text) unless error/aborted
          if (entry.type === 'message' && entry.message.role === 'assistant') {
            const msg = entry.message;
            const hasText = hasTextContent(msg.content);
            const isErrorOrAborted = msg.stopReason && msg.stopReason !== 'stop' && msg.stopReason !== 'toolUse';
            if (!hasText && !isErrorOrAborted) return false;
          }

          // Apply filter mode
          const isSettingsEntry = ['label', 'custom', 'context_edit', 'model_change', 'thinking_level_change'].includes(entry.type);
          let passesFilter = true;

          switch (filterMode) {
            case 'user-only':
              passesFilter = entry.type === 'message' && entry.message.role === 'user';
              break;
            case 'no-tools':
              passesFilter = !isSettingsEntry && !(entry.type === 'message' && entry.message.role === 'toolResult');
              break;
            case 'labeled-only':
              passesFilter = label !== undefined;
              break;
            case 'all':
              passesFilter = true;
              break;
            default: // 'default'
              passesFilter = !isSettingsEntry;
              break;
          }

          if (!passesFilter) return false;

          // Apply search filter
          if (searchTokens.length > 0) {
            const nodeText = getSearchableText(entry, label);
            if (!searchTokens.every(t => nodeText.includes(t))) return false;
          }

          return true;
        });

        // Recalculate visual structure based on visible tree
        recalculateVisualStructure(filtered, flatNodes);

        return filtered;
      }

      /**
       * Recompute indentation/connectors for the filtered view
       *
       * Filtering can hide intermediate entries; descendants attach to the nearest visible ancestor.
       * Keep indentation semantics aligned with flattenTree() so single-child chains don't drift right.
       */
