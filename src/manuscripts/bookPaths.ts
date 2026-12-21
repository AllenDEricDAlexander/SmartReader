/** A book uses POSIX relative paths even when the chosen folder lives on Windows. */
export function withinBook(base: string, relative: string): string {
    if (/^[\\/]|^[a-z][\w+.-]*:|[\u0000-\u001f\\]/i.test(relative)) {
        throw new Error(`书稿路径必须是相对路径：${relative}`);
    }
    const parts = base.split('/').filter(Boolean);
    for (const part of relative.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (!parts.length) throw new Error(`路径超出书稿范围：${relative}`);
            parts.pop();
        } else parts.push(part);
    }
    return parts.join('/');
}

export function parentDirectory(path: string) {
    return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

export function baseName(path: string) {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

export function resolveBookUrl(base: string, url: string) {
    const path = url.split(/[?#]/, 1)[0];
    let decoded: string;
    try {
        decoded = decodeURIComponent(path);
    } catch {
        throw new Error(`无法解析链接：${url}`);
    }
    if (!decoded) throw new Error(`链接没有文件名：${url}`);
    return withinBook(base, decoded);
}

export function relativeUrl(base: string, destination: string) {
    const from = base.split('/').filter(Boolean);
    const to = destination.split('/');
    while (from.length && from[0] === to[0]) {
        from.shift();
        to.shift();
    }
    return '../'.repeat(from.length) + to.map(segment =>
        segment.replace(/[\s%#?()<>\[\]"'\\]/gu, char =>
            '%' + [...new TextEncoder().encode(char)].map(value => value.toString(16).padStart(2, '0')).join('%')),
    ).join('/');
}

export function validateName(value: string) {
    const name = value.trim();
    if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || name.endsWith('.')) {
        throw new Error('请输入有效的文件名，不能包含路径或特殊符号。');
    }
    if (new TextEncoder().encode(name).length > 230) throw new Error('文件名太长，请缩短后重试。');
    return name;
}

export function safeFileStem(title: string) {
    return [...title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim()].slice(0, 55).join('').replace(/[. ]+$/, '') || '未命名';
}
