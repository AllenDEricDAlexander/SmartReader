(() => {
    'use strict';

    const sections = [...document.querySelectorAll('.article-page')];
    const navLinks = [...document.querySelectorAll('[data-chapter-link]')];
    const search = document.querySelector('#book-search');
    const results = document.querySelector('#search-results');
    const toc = document.querySelector('#book-toc');
    const sidebarButton = document.querySelector('#toggle-sidebar');
    const themeButton = document.querySelector('#toggle-theme');
    const backdrop = document.querySelector('#reader-backdrop');
    const mobile = window.matchMedia('(max-width: 800px)');
    const darkPreference = window.matchMedia('(prefers-color-scheme: dark)');
    const narrowOutline = window.matchMedia('(max-width: 1120px)');
    const themeKey = 'smartreader-book-theme';

    function openSidebar(open) {
        document.body.dataset.sidebar = open ? 'open' : 'closed';
        sidebarButton.setAttribute('aria-expanded', String(open));
        backdrop.hidden = !(open && mobile.matches);
    }

    function currentTarget() {
        try {
            return document.getElementById(decodeURIComponent(location.hash.slice(1)));
        } catch {
            return null;
        }
    }

    function showChapter() {
        const target = currentTarget();
        const selected = target?.closest('.article-page') || sections[0];
        if (!selected) return;
        sections.forEach(section => { section.hidden = section !== selected; });
        navLinks.forEach(link => {
            if (link.getAttribute('href') === '#' + selected.id) {
                link.setAttribute('aria-current', 'page');
                let ancestor = link.parentElement;
                while (ancestor && ancestor !== toc) {
                    if (ancestor.tagName === 'DETAILS') ancestor.open = true;
                    ancestor = ancestor.parentElement;
                }
            } else {
                link.removeAttribute('aria-current');
            }
        });
        if (target?.closest('.article-page')) {
            // Reveal a chapter before scrolling to a heading or footnote inside it.
            let ancestor = target.parentElement;
            while (ancestor && ancestor !== selected) {
                if (ancestor.tagName === 'DETAILS') ancestor.open = true;
                ancestor = ancestor.parentElement;
            }
            requestAnimationFrame(() => target.scrollIntoView({block: 'start'}));
        } else if (target?.id !== 'reader-main') {
            window.scrollTo(0, 0);
        }
    }

    const searchIndex = sections.map(section => ({
        id: section.id,
        title: section.getAttribute('aria-label'),
        text: section.querySelector('.sr-book-content').textContent.replace(/\s+/g, ' ').trim(),
    }));

    function searchBook() {
        const query = search.value.trim().toLocaleLowerCase();
        results.replaceChildren();
        results.hidden = !query;
        toc.hidden = Boolean(query);
        if (!query) return;
        const matches = searchIndex.filter(item => (item.title + ' ' + item.text).toLocaleLowerCase().includes(query));
        const count = document.createElement('p');
        count.className = 'search-count';
        count.textContent = matches.length ? '找到 ' + matches.length + ' 章' : '没有匹配的章节';
        results.append(count);
        for (const match of matches.slice(0, 50)) {
            const link = document.createElement('a');
            link.className = 'search-hit';
            link.href = '#' + match.id;
            const title = document.createElement('strong');
            title.textContent = match.title;
            const excerpt = document.createElement('span');
            const start = Math.max(0, match.text.toLocaleLowerCase().indexOf(query) - 28);
            const end = Math.min(match.text.length, start + 88);
            excerpt.textContent = (start > 0 ? '…' : '') + match.text.slice(start, end) + (end < match.text.length ? '…' : '');
            link.append(title, excerpt);
            results.append(link);
        }
        if (matches.length > 50) {
            const remaining = document.createElement('p');
            remaining.className = 'search-count';
            remaining.textContent = '显示前 50 章，请缩小搜索范围。';
            results.append(remaining);
        }
    }

    function readTheme() {
        try { return localStorage.getItem(themeKey); } catch { return null; }
    }

    function applyTheme(theme) {
        document.documentElement.dataset.theme = theme;
        themeButton.setAttribute('aria-pressed', String(theme === 'dark'));
        themeButton.textContent = theme === 'dark' ? '浅色' : '深色';
    }

    function updateOutline(matches) {
        document.querySelectorAll('.article-outline details').forEach(details => { details.open = !matches; });
    }

    openSidebar(!mobile.matches);
    updateOutline(narrowOutline.matches);
    applyTheme(readTheme() || (darkPreference.matches ? 'dark' : 'light'));
    showChapter();

    sidebarButton.addEventListener('click', () => openSidebar(document.body.dataset.sidebar !== 'open'));
    backdrop.addEventListener('click', () => { openSidebar(false); sidebarButton.focus(); });
    mobile.addEventListener('change', event => openSidebar(!event.matches));
    narrowOutline.addEventListener('change', event => updateOutline(event.matches));
    darkPreference.addEventListener('change', event => { if (!readTheme()) applyTheme(event.matches ? 'dark' : 'light'); });
    themeButton.addEventListener('click', () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(theme);
        try { localStorage.setItem(themeKey, theme); } catch {}
    });
    search.addEventListener('input', searchBook);
    search.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            search.value = '';
            searchBook();
            event.stopPropagation();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && mobile.matches && document.body.dataset.sidebar === 'open') {
            openSidebar(false);
            sidebarButton.focus();
        }
    });
    document.addEventListener('click', event => {
        const anchor = event.target.closest('a[href^="#"]');
        if (!anchor) return;
        if (mobile.matches && anchor.closest('#reader-sidebar')) {
            openSidebar(false);
            document.querySelector('#reader-main').focus({preventScroll: true});
        }
        if (anchor.hash === location.hash) showChapter();
    });
    window.addEventListener('hashchange', showChapter);
})();
