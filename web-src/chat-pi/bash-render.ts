/* Φ phi — Vendored from @earendil-works/pi-coding-agent/dist/core/export-html/template.js
       (MIT-licensed, Mario Zechner / earendil-works). See
       web-src/chat-pi/bash-render.LICENSE.
       Source: template.js:928-944 (bash case in renderToolCall) plus the
       formatExpandableOutput helper at template.js:848-906 and the
       replaceTabs helper at template.js:812-814.
       JS → TS adaptation: use `escapeHtml` from web-src/util.ts, return
       an HTMLElement directly (caller decides where to attach), and
       expose a typed BashCallInput shape. The DOM structure
       (.tool-execution {status}, .tool-command, .tool-output, expandable
       collapse) is preserved verbatim so the vendored CSS at
       web/vendor/pi-template.css resolves to the same look as upstream. */

import { escapeHtml } from '../util.js';

export type BashStatus = 'pending' | 'success' | 'error';

export interface ToolDisclosure {
    expanded: Set<string>;
    messageIndex: number;
    cancelled: boolean;
}

export interface BashCallInput {
    disclosure?: ToolDisclosure;
    id: string;
    command: string;
    output?: string;
    status: BashStatus;
    details?: unknown;
}

// Static exports keep the upstream preview. Interactive calls have a
// single disclosure for the entire result, including diffs and exit status.
export function bindToolHeader(
    header: HTMLElement,
    input: Pick<BashCallInput, 'id' | 'status' | 'disclosure'>,
    preview: () => void,
) {
    const { disclosure, id, status } = input;
    let toggle = preview;
    if (disclosure) {
        const row = header.parentElement!;
        const key = `${disclosure.messageIndex}:${id}`;
        row.dataset.toolId = id;
        row.dataset.toolKey = key;
        const label = document.createElement('span');
        label.className = 'tool-summary';
        label.append(...header.childNodes);
        const outcome = document.createElement('span');
        outcome.className = 'tool-outcome';
        outcome.textContent = disclosure.cancelled
            ? 'Cancelled'
            : status === 'error'
              ? 'Failed'
              : status === 'success'
                ? 'Done'
                : 'No result yet';
        header.append(label, outcome);
        const show = (open: boolean) => {
            row.classList.toggle('folded', !open);
            header.setAttribute('aria-expanded', String(open));
        };
        show(disclosure.expanded.has(key));
        toggle = () => {
            const open = !disclosure.expanded.delete(key);
            if (open) disclosure.expanded.add(key);
            show(open);
        };
    }
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
    header.addEventListener('click', toggle);
    header.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
        }
    });
}

const PREVIEW_LINES = 20;

/**
 * Parse the vendored expandable-output HTML into a DOM element.
 * Exported for tool-render.ts so every tool block shares the exact
 * upstream `.tool-output` structure the vendored CSS targets.
 */
export function expandableOutputElement(
    text: string,
    maxLines: number = PREVIEW_LINES,
    previewFromTail = false,
): HTMLElement | null {
    const html = formatExpandableOutput(text, maxLines, previewFromTail);
    const parsed = new DOMParser().parseFromString(
        `<div>${html}</div>`,
        'text/html',
    );
    const inner = parsed.body.firstElementChild?.firstElementChild;
    return inner instanceof HTMLElement ? inner : null;
}

/** Vendored from upstream template.js:812 — replaces tabs with 3 spaces. */
function replaceTabs(text: string): string {
    return text.replace(/\t/g, '   ');
}

/**
 * Vendored from upstream template.js:848-906 (formatExpandableOutput with
 * no language hint). Plain-text output variant. Builds preview/full pre
 * blocks when output > PREVIEW_LINES; otherwise a single non-expandable block.
 */
function formatExpandableOutput(
    text: string,
    maxLines: number,
    previewFromTail = false,
): string {
    text = replaceTabs(text);
    const lines = text.split('\n');
    const displayLines = previewFromTail
        ? lines.slice(-maxLines)
        : lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;

    if (remaining > 0) {
        let out =
            '<div class="tool-output expandable" onclick="if(window.getSelection().toString())return;this.classList.toggle(\'expanded\')">';
        out += '<div class="output-preview">';
        for (const line of displayLines) {
            out += `<div>${escapeHtml(replaceTabs(line))}</div>`;
        }
        const hint = previewFromTail
            ? `... ${remaining} more lines (↵ to expand)`
            : `... (${remaining} more lines, ↵ to expand)`;
        out += `<div class="expand-hint" data-remaining="${remaining}">${hint}</div></div>`;
        out += '<div class="output-full">';
        for (const line of lines) {
            out += `<div>${escapeHtml(replaceTabs(line))}</div>`;
        }
        out += `<div class="expand-hint" data-remaining="${remaining}">(↵ to collapse)</div>`;
        out += '</div></div>';
        return out;
    }

    let out = '<div class="tool-output">';
    for (const line of lines) {
        out += `<div>${escapeHtml(replaceTabs(line))}</div>`;
    }
    out += '</div>';
    return out;
}

/**
 * Renders a `.tool-execution` block matching the upstream HTML export
 * format. Vendored from template.js:928-944 (bash case). Status maps to
 * the `.tool-execution.{pending|success|error}` class triplet.
 */
export function renderBashExecution(input: BashCallInput): HTMLElement {
    const { id, command, output, status } = input;
    const safeId = escapeHtml(id);
    const wrapper = document.createElement('div');
    wrapper.className = `tool-execution ${status}${status === 'error' ? ' folded' : ''}`;
    wrapper.id = `tool-call-${safeId}`;

    const head = document.createElement('div');
    head.className = 'tool-command';
    head.textContent = `$ ${command || '...'}`;
    wrapper.appendChild(head);

    const syncHints = (): void => {
        const expandable = wrapper.querySelector<HTMLElement>(
            '.tool-output.expandable',
        );
        const expanded = expandable?.classList.contains('expanded') ?? false;
        wrapper
            .querySelectorAll<HTMLElement>('.expand-hint')
            .forEach((hint) => {
                const remaining = hint.getAttribute('data-remaining');
                if (remaining === null) return;
                hint.textContent = expanded
                    ? '(↵ to collapse)'
                    : `... ${remaining} more lines (↵ to expand)`;
            });
    };
    const toggle = (): void => {
        // Error blocks render folded (CSS hides the body via `.folded`);
        // the header click unfolds them. Non-error blocks keep the
        // vendored expandable preview toggle.
        if (status === 'error') {
            wrapper.classList.toggle('folded');
            return;
        }
        const target = wrapper.querySelector<HTMLElement>(
            '.tool-output.expandable',
        );
        if (!target) return;
        target.classList.toggle('expanded');
        syncHints();
    };
    bindToolHeader(head, input, toggle);

    if (status === 'pending' && (!output || output.trim() === '')) {
        const running = document.createElement('div');
        running.className = 'tool-output';
        running.textContent = input.disclosure
            ? 'No result received.'
            : 'running…';
        wrapper.appendChild(running);
        return wrapper;
    }

    if (output && output.trim() !== '') {
        // formatExpandableOutput returns HTML with `escapeHtml` applied to
        // every line; expandableOutputElement parses it via DOMParser
        // instead of innerHTML to satisfy the no-innerHTML lint while
        // preserving the upstream `.tool-output` / `.output-preview` /
        // `.output-full` structure.
        const inner = expandableOutputElement(
            output.trim(),
            input.disclosure ? Infinity : PREVIEW_LINES,
            true,
        );
        if (inner) wrapper.appendChild(inner);
    }

    const details = input.details;
    if (
        status === 'error' &&
        details &&
        typeof details === 'object' &&
        typeof (details as { exitCode?: unknown }).exitCode === 'number'
    ) {
        const footer = document.createElement('div');
        footer.className = 'tool-status-footer';
        footer.textContent = `(exit ${(details as { exitCode: number }).exitCode})`;
        wrapper.appendChild(footer);
    }

    const expandable = wrapper.querySelector<HTMLElement>(
        '.tool-output.expandable',
    );
    if (expandable) {
        expandable.addEventListener('click', () => {
            void Promise.resolve().then(syncHints);
        });
    }

    return wrapper;
}
