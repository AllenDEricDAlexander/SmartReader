/** A closed MathML vocabulary. Unknown constructs retain their original TeX. */
export function mathMLToTypst(element: Element, quote: (value: string) => string): string | undefined {
    let count = 0;
    const text = (value: string) => `#text(${quote(value)})`;
    const wrap = (name: string, parts: string[]) => `#math.${name}(${parts.map((part) => `[${part}]`).join(', ')})`;
    const visit = (node: Element, depth: number): string | undefined => {
        if (depth > 48 || ++count > 2500) return undefined;
        const tag = node.localName.toLowerCase();
        if (tag === 'annotation' || tag === 'annotation-xml') return '';
        if (tag === 'semantics') return node.firstElementChild ? visit(node.firstElementChild, depth + 1) : undefined;
        const value = node.textContent ?? '';
        if (tag === 'mi') {
            const variant = node.getAttribute('mathvariant');
            if (variant && !['normal', 'italic', 'bold', 'bold-italic'].includes(variant)) return undefined;
            const body = variant === 'normal' || value.length > 2 ? text(value) : `#math.italic[${text(value)}]`;
            return variant?.startsWith('bold') ? `#math.bold[${body}]` : body;
        }
        if (tag === 'mn' || tag === 'mtext' || tag === 'ms') return text(value);
        if (tag === 'mo') {
            if (value === '\u2061' || value === '\u2062' || value === '\u2063') return '';
            const delimiter: Record<string, string> = {'[': 'bracket.l', ']': 'bracket.r', '(': 'paren.l', ')': 'paren.r', '{': 'brace.l', '}': 'brace.r'};
            if (delimiter[value]) return `#sym.${delimiter[value]}`;
            const kind = /^[=<>≤≥≈≠∈∉∝≃≡→←↔⇒⇔]$/.test(value) ? 'relation'
                : /^[+−\-×÷·±∓∪∩]$/.test(value) ? 'binary'
                : /^[([{⟨⌈⌊]$/.test(value) ? 'opening'
                : /^[)\]}⟩⌉⌋]$/.test(value) ? 'closing'
                : /^[,;:]$/.test(value) ? 'punctuation' : undefined;
            if (/^[∑∏∫∮⋃⋂]$/.test(value)) return `#math.op(${quote(value)}, limits: ${node.getAttribute('movablelimits') === 'false' ? 'false' : 'true'})`;
            return kind ? `#math.class(${quote(kind)})[${text(value)}]` : text(value);
        }
        if (tag === 'mspace') {
            if (node.hasAttribute('linebreak')) return '#linebreak()';
            const width = node.getAttribute('width') ?? '';
            const match = /^(-?\d+(?:\.\d+)?)em$/.exec(width);
            return match ? `#h(${Math.max(-0.5, Math.min(4, Number(match[1])))}em)` : '#h(0.2em)';
        }
        if (tag === 'mtable') {
            const rows = Array.from(node.children);
            if (!rows.length || rows.length > 24 || rows.some((row) => row.localName !== 'mtr' || row.children.length > 24)) return undefined;
            const converted = rows.map((row) => Array.from(row.children).map((cell) => visit(cell, depth + 1)));
            if (converted.some((row) => row.some((cell) => cell === undefined))) return undefined;
            return `#math.mat(delim: none, ${converted.map((row) => `(${row.map((cell) => `[${cell}]`).join(',')},)`).join(',')})`;
        }
        const children = Array.from(node.children).filter((child) => !['annotation', 'annotation-xml'].includes(child.localName));
        const parts = children.map((child) => visit(child, depth + 1));
        if (parts.some((part) => part === undefined)) return undefined;
        const bodies = parts as string[];
        if (tag === 'mrow' && children.length >= 3 && children[0].localName === 'mo' && children[children.length - 1].localName === 'mo'
            && (children[0].getAttribute('stretchy') === 'true' || children[0].getAttribute('fence') === 'true') && (children[children.length - 1].getAttribute('stretchy') === 'true' || children[children.length - 1].getAttribute('fence') === 'true')) {
            return wrap('lr', [bodies.join('')]);
        }
        if (['math', 'mrow', 'mstyle', 'mtd'].includes(tag)) {
            const variant = node.getAttribute('mathvariant');
            if (variant && !['normal', 'italic', 'bold', 'bold-italic'].includes(variant)) return undefined;
            return bodies.join('');
        }
        if (tag === 'mfrac' && bodies.length === 2) return wrap('frac', bodies);
        if (tag === 'msqrt' && bodies.length) return wrap('sqrt', [bodies.join('')]);
        if (tag === 'mroot' && bodies.length === 2) return wrap('root', [bodies[1], bodies[0]]);
        if (['msup', 'msub', 'mover', 'munder'].includes(tag) && bodies.length === 2) {
            if (tag === 'mover' && node.getAttribute('accent') === 'true' && /^[~^¯→˙¨]$/.test(children[1].textContent ?? '')) {
                return `#math.accent([${bodies[0]}], ${quote(children[1].textContent ?? '')})`;
            }
            return `#math.attach([${bodies[0]}], ${tag === 'msup' || tag === 'mover' ? 't' : 'b'}: [${bodies[1]}])`;
        }
        if (['msubsup', 'munderover'].includes(tag) && bodies.length === 3) return `#math.attach([${bodies[0]}], b: [${bodies[1]}], t: [${bodies[2]}])`;
        if (tag === 'mfenced') {
            const open = node.getAttribute('open') ?? '(';
            const close = node.getAttribute('close') ?? ')';
            return wrap('lr', [text(open) + bodies.join(text(',')) + text(close)]);
        }
        // KaTeX layout hacks, arbitrary CSS, enclosures and nonstandard MathML are
        // deliberately unsupported, rather than silently changing their meaning.
        return undefined;
    };
    return visit(element, 0);
}
