/* DSH Web 模块。仅依赖宿主 React，样式限制在本插件的设置页内。 */
window.__ModuleLoader__.load({
  id: 'dsh-npm-release',
  factory(require) {
    const { createElement: h, useState, useEffect, useRef, useId } = require('react')
    const english = () => document.documentElement.lang.startsWith('en')
    const styles = `
      .nr-panel {
        --ink: var(--dsw-alias-label-primary, #191d26);
        --muted: var(--dsw-alias-label-secondary, #626b7b);
        --line: var(--dsw-alias-border-l3, #dfe3e9);
        --paper: var(--dsw-alias-bg-layer-1, #fff);
        --subtle: color-mix(in srgb, var(--ink) 3%, var(--paper));
        --rule: color-mix(in srgb, var(--ink) 8%, transparent);
        --accent: #c53830; --positive: #127454; --pending: #996009;
        --code: "Cascadia Mono", Consolas, monospace;
        container: npm-release / inline-size;
        box-sizing: border-box; color: var(--ink); color-scheme: light;
        width: 100%; max-width: 720px; margin: 0 auto; padding: 14px 4px 28px;
        font: 14px/1.55 "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif;
        overflow-wrap: anywhere;
      }
      body[data-ds-dark-theme] .nr-panel, [data-theme="dark"] .nr-panel {
        --ink: var(--dsw-alias-label-primary, #f2f3f6);
        --muted: var(--dsw-alias-label-secondary, #adb4c1);
        --line: var(--dsw-alias-border-l3, #41444d);
        --paper: var(--dsw-alias-bg-layer-1, #24262d);
        --accent: #ff9188; --positive: #6bdbac; --pending: #f6c16a;
        color-scheme: dark;
      }
      .nr-panel *, .nr-panel *:before, .nr-panel *:after { box-sizing: border-box; min-width: 0; }
      .nr-panel :is(h2,h3,p,dl,dd,pre) { margin: 0; }
      .nr-panel h2 { font: inherit; font-size: 22px; line-height: 1.3; font-weight: 700; letter-spacing: -.4px; }
      .nr-panel h3 { font: inherit; font-size: 15px; font-weight: 600; }
      .nr-panel strong { font-weight: 600; }
      .nr-panel svg { display: block; flex-shrink: 0; }
      .nr-panel .nr-row, .nr-panel .nr-actions, .nr-panel .nr-status, .nr-panel .nr-bar {
        display: flex; align-items: center; gap: 9px;
      }
      .nr-panel .nr-actions { flex-wrap: wrap; gap: 8px; }
      .nr-panel .nr-bar { justify-content: space-between; flex-wrap: wrap; gap: 10px; }
      .nr-panel .nr-grow { flex: 1; }
      .nr-panel .nr-stack { display: grid; gap: 14px; }
      .nr-panel .nr-muted, .nr-panel .nr-help, .nr-panel dt { color: var(--muted); }
      .nr-panel .nr-help, .nr-panel .nr-status { font-size: 12.5px; line-height: 1.55; }
      .nr-panel .nr-help { display: block; margin-top: 3px; font-weight: 400; }
      .nr-panel .nr-status { gap: 6px; }
      .nr-panel .nr-ok { color: var(--positive); }
      .nr-panel .nr-error { color: var(--accent); }
      .nr-panel .nr-warn { color: var(--pending); }
      .nr-panel .nr-mono, .nr-panel pre { font: 13px/1.6 var(--code); }
      .nr-panel :is(button,input,select,a) {
        appearance: none; margin: 0; font: inherit; font-size: 13px; color: inherit;
        border: 1px solid var(--line); border-radius: 8px; background: var(--paper);
        padding: 0 11px; min-height: 35px; transition: background .16s, border-color .16s, box-shadow .16s;
      }
      .nr-panel :is(button,a) {
        display: inline-flex; align-items: center; justify-content: center; gap: 6px;
        text-decoration: none; cursor: pointer; font-weight: 500; line-height: 1.4; padding-block: 6px;
      }
      .nr-panel :is(button:enabled,a):hover { background: var(--subtle); border-color: color-mix(in srgb, var(--ink) 26%, transparent); }
      .nr-panel :is(button,input,select):disabled { cursor: not-allowed; opacity: .6; }
      .nr-panel :is(button,a,summary,input,select):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      .nr-panel :is(button,a).nr-primary {
        background: #c7352c; border-color: #b93028; color: #fff; padding-inline: 15px; font-weight: 600;
        box-shadow: 0 1px 2px #7f21121c;
      }
      .nr-panel :is(button:enabled,a).nr-primary:hover { background: #ae2922; border-color: #a22520; }
      .nr-panel button.nr-primary:disabled { opacity: .57; box-shadow: none; }
      .nr-panel button.nr-plain { background: transparent; border-color: transparent; padding-inline: 7px; }
      .nr-panel button.nr-plain:enabled:hover { background: var(--rule); border-color: transparent; }
      .nr-panel .nr-head { gap: 13px; margin-bottom: 20px; }
      .nr-panel .nr-mark {
        display: grid; place-items: center; width: 48px; height: 48px; flex: none;
        border-radius: 14px; background: linear-gradient(145deg, #f1534320, #eb4f3910);
        box-shadow: inset 0 0 0 1px #e4473518;
      }
      .nr-panel .nr-access { margin-top: 4px; flex-wrap: wrap; column-gap: 9px; row-gap: 1px; }
      .nr-panel .nr-dot { display: inline-block; width: 7px; height: 7px; background: currentColor; border-radius: 50%; flex: none; }
      .nr-panel .nr-divider { width: 1px; height: 12px; background: var(--line); }
      .nr-panel .nr-nav { display: flex; border-bottom: 1px solid var(--line); gap: clamp(12px, 5cqi, 32px); margin-bottom: 20px; }
      .nr-panel .nr-nav button {
        position: relative; padding: 11px 1px 13px; font-size: 14px; gap: 7px;
        border: 0; border-radius: 0; background: transparent; color: var(--muted);
      }
      .nr-panel .nr-nav button:enabled:hover { color: var(--ink); background: transparent; }
      .nr-panel .nr-nav button[aria-pressed=true] { color: var(--accent); font-weight: 600; }
      .nr-panel .nr-nav button[aria-pressed=true]:after {
        content: ""; position: absolute; inset: auto 0 -1px; height: 2.5px; border-radius: 3px; background: currentColor;
      }
      .nr-panel .nr-count { padding: 0 6px; background: var(--rule); border-radius: 6px; font-size: 12px; line-height: 19px; }
      .nr-panel .nr-box {
        background: var(--paper); border: 1px solid var(--line); border-radius: 14px;
        box-shadow: 0 2px 5px #161c2905;
      }
      .nr-panel .nr-pad { padding: 16px 18px; }
      .nr-panel .nr-field { display: flex; align-items: center; gap: 16px; padding: 16px 0; margin-inline: 19px; }
      .nr-panel .nr-field + .nr-field, .nr-panel .nr-entry + .nr-entry { border-top: 1px solid var(--rule); }
      .nr-panel .nr-field-name { display: flex; flex: 1; gap: 11px; align-items: flex-start; font-weight: 600; }
      .nr-panel .nr-field-name > svg { margin-top: 2px; color: var(--muted); }
      .nr-panel .nr-control { position: relative; display: block; width: clamp(140px, 32cqi, 208px); }
      .nr-panel .nr-control > svg { position: absolute; top: 50%; right: 10px; transform: translateY(-50%); pointer-events: none; }
      .nr-panel :is(input:not([type=checkbox]),select) { width: 100%; height: 36px; }
      .nr-panel :is(input:not([type=checkbox]),select):enabled:hover { border-color: color-mix(in srgb, var(--ink) 28%, transparent); }
      .nr-panel :is(input:not([type=checkbox]),select):focus-visible {
        outline: 0; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent);
      }
      .nr-panel input[aria-invalid=true] { border-color: var(--accent); }
      .nr-panel input::placeholder { color: var(--muted); opacity: .85; }
      .nr-panel select { padding-right: 30px; cursor: pointer; }
      .nr-panel input[type=checkbox] {
        width: 40px; min-height: 23px; padding: 3px; background: color-mix(in srgb, var(--ink) 27%, var(--paper));
        border: 0; border-radius: 20px; cursor: pointer; flex: none;
      }
      .nr-panel input[type=checkbox]:before {
        content: ""; display: block; width: 17px; height: 17px; border-radius: 50%;
        background: #fff; box-shadow: 0 1px 3px #12152230; transition: transform .18s;
      }
      .nr-panel input[type=checkbox]:checked { background: #cf382e; }
      .nr-panel input[type=checkbox]:checked:before { transform: translateX(17px); }
      .nr-panel .nr-foot {
        padding: 13px 18px; border-top: 1px solid var(--rule); border-radius: 0 0 14px 14px;
        background: var(--subtle);
      }
      .nr-panel .nr-foot .nr-actions { margin-left: auto; }
      .nr-panel .nr-task-heading { margin: 24px 0 10px; }
      .nr-panel .nr-empty { padding: 30px 15px; text-align: center; }
      .nr-panel .nr-empty > svg { margin: 0 auto 12px; color: var(--muted); }
      .nr-panel .nr-info {
        border-radius: 10px; padding: 12px 14px; background: color-mix(in srgb, currentColor 6%, var(--paper));
        border: 1px solid color-mix(in srgb, currentColor 16%, transparent); font-size: 13px;
      }
      .nr-panel .nr-job { margin-bottom: 14px; gap: 10px; }
      .nr-panel .nr-info + .nr-nav { margin-top: 12px; }
      .nr-panel .nr-job:has(a) { border-color: color-mix(in srgb, var(--pending) 40%, transparent); }
      .nr-panel .nr-job .nr-status { font-weight: 500; }
      .nr-panel .nr-badge {
        display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; flex: none;
        background: color-mix(in srgb, currentColor 8%, var(--paper)); padding: 3px 9px; border-radius: 20px;
      }
      .nr-panel .nr-entry { padding: 0 16px; }
      .nr-panel .nr-entry > summary, .nr-panel button.nr-item {
        width: 100%; display: flex; align-items: center; text-align: left; cursor: pointer; gap: 10px;
        padding: 14px 0; border: 0; border-radius: 3px; background: transparent; font-size: 14px; line-height: 1.5;
      }
      .nr-panel summary::-webkit-details-marker { display: none; }
      .nr-panel button.nr-item:enabled:hover { background: transparent; }
      .nr-panel .nr-entry > summary:hover strong, .nr-panel button.nr-item:hover strong { color: var(--accent); }
      .nr-panel .nr-entry > summary > svg:last-child, .nr-panel button.nr-item > svg:last-child { transform: rotate(-90deg); color: var(--muted); }
      .nr-panel .nr-entry[open] > summary > svg:last-child, .nr-panel button.nr-item[aria-expanded=true] > svg:last-child { transform: none; }
      .nr-panel .nr-detail { padding: 12px 0 16px; border-top: 1px solid var(--rule); font-size: 13px; gap: 12px; }
      .nr-panel dl { display: grid; grid-template-columns: minmax(70px,auto) minmax(0,1fr); gap: 6px 14px; }
      .nr-panel .nr-detail summary { cursor: pointer; color: var(--muted); }
      .nr-panel pre { margin: 7px 0; background: var(--subtle); white-space: pre-wrap; padding: 12px; border-radius: 8px; max-height: 250px; overflow: auto; user-select: text; }
      .nr-panel .nr-search { width: auto; flex: 1; }
      .nr-panel .nr-search > svg { left: 11px; color: var(--muted); }
      .nr-panel .nr-search input { padding-left: 34px; }
      .nr-panel .nr-token-head { gap: 12px; }
      .nr-panel .nr-token-icon {
        display: grid; place-items: center; border-radius: 10px; flex: none;
        width: 38px; height: 38px; color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--paper));
      }
      .nr-panel .nr-token-label { display: grid; gap: 7px; font-size: 13px; font-weight: 600; }
      .nr-panel .nr-token-label input { font-weight: 400; }
      .nr-panel .nr-token-row { display: grid; gap: 12px; padding: 16px 0; margin: 0 18px; }
      .nr-panel .nr-token-row + .nr-token-row { border-top: 1px solid var(--rule); }
      .nr-panel .nr-token-row .nr-actions { gap: 6px; }
      .nr-panel .nr-token-row button { min-height: 32px; }
      .nr-panel .nr-token-title { flex-wrap: wrap; gap: 7px; }
      .nr-panel .nr-token-note { align-items: flex-start; font-size: 12.5px; }
      .nr-panel .nr-token-note > svg { margin-top: 2px; }
      .nr-panel .nr-token-result { display: flex; align-items: flex-start; gap: 8px; }
      .nr-panel .nr-token-result > svg { margin-top: 2px; }
      .nr-panel .nr-confirm { display: grid; gap: 10px; }
      .nr-panel .nr-confirm code { user-select: all; }
      .nr-panel .nr-spin, .nr-panel [aria-busy=true] svg { animation: nr-turn 1.1s linear infinite; }
      @keyframes nr-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        .nr-panel *, .nr-panel *:before { transition: none; animation: none; }
      }
      @container npm-release (max-width: 510px) {
        .nr-panel .nr-nav { justify-content: space-between; gap: 5px; }
        .nr-panel .nr-nav .nr-count { display: none; }
      }
      @container npm-release (max-width: 450px) {
        .nr-panel .nr-field { margin-inline: 14px; gap: 10px; }
        .nr-panel .nr-field-name { gap: 7px; }
        .nr-panel .nr-nav button { gap: 5px; font-size: 13px; }
        .nr-panel .nr-foot, .nr-panel .nr-pad { padding: 13px; }
        .nr-panel .nr-head { gap: 10px; }
        .nr-panel .nr-refresh-label { display: none; }
        .nr-panel .nr-token-row { margin-inline: 13px; }
        .nr-panel .nr-token-row button { padding-inline: 9px; }
      }
      @container npm-release (max-width: 370px) {
        .nr-panel .nr-nav svg, .nr-panel .nr-field-name > svg, .nr-panel .nr-entry > summary > svg:first-child { display: none; }
        .nr-panel .nr-field:has(.nr-control) { display: grid; }
        .nr-panel .nr-field .nr-control { width: 100%; }
        .nr-panel .nr-mark { width: 38px; height: 38px; border-radius: 11px; }
        .nr-panel h2 { font-size: 19px; }
        .nr-panel .nr-access { column-gap: 6px; font-size: 12px; }
        .nr-panel .nr-filter { width: 110px; }
        .nr-panel .nr-entry { padding-inline: 12px; }
        .nr-panel .nr-entry > summary { gap: 6px; }
      }
    `

    const paths = {
      box: 'M12 2 2.8 7v10L12 22l9.2-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.6l9 5',
      refresh: 'M20 5v5h-5M4 19v-5h5M5 9a7.5 7.5 0 0 1 12.5-3L20 9M4 15l2.5 3A7.5 7.5 0 0 0 19 15',
      preferences: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
      tokens: 'M14 3a6.5 6.5 0 0 0-6 9L2 18v4h4v-3h3v-3l2-1a6.5 6.5 0 1 0 3-12Zm2 4h.01',
      plus: 'M12 5v14M5 12h14',
      layers: 'm12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
      history: 'M3 4v6h6M3.4 10A9 9 0 1 1 4 16M12 7v5l3 2',
      globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18Z',
      tag: 'M3 4a1 1 0 0 1 1-1h8l9 9a1.5 1.5 0 0 1 0 2l-7 7a1.5 1.5 0 0 1-2 0l-9-9ZM9 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
      shield: 'M12 2.5c2.4 1.8 5.4 3 8 3.5v5c0 5.2-3.9 8.5-8 10.5C7.9 19.5 4 16.2 4 11V6c2.6-.5 5.6-1.7 8-3.5ZM8.5 12l2.2 2.2 4.8-5',
      terminal: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM7 9l3 3-3 3m6 0h4',
      lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm6 4v3',
      down: 'm6 9 6 6 6-6',
      check: 'm4.5 12 5 5 10-11',
      saved: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',
      activity: 'M2 12h5l3-9 4 18 3-9h5',
      copy: 'M9 9h11v12H9zM15 5V3H3v12h2',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
      alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6m0 3v.2',
      external: 'M14 3h7v7M21 3 10 14m0-10H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-5',
      download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
    }
    function icon(name, size = 16, className) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', className, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: paths[name] }))
    }
    function mark() {
      return h('div', { className: 'nr-mark', 'aria-hidden': true },
        h('svg', { width: 36, height: 36, viewBox: '0 0 36 36', fill: '#d93c30' },
          h('path', { d: 'M18 13.4 28.6 18.9 18 24.4 7.4 18.9Z' }),
          h('path', { d: 'M7.4 18.9 18 24.4V32.2L7.4 26.7Z', opacity: .6 }),
          h('path', { d: 'M28.6 18.9 18 24.4V32.2L28.6 26.7Z', opacity: .82 }),
          h('path', { d: 'M18 12.6V3.8M13.2 8.4 18 3.4 22.8 8.4', fill: 'none', stroke: '#d93c30',
            strokeWidth: 2.8, strokeLinecap: 'round', strokeLinejoin: 'round' })))
    }

    async function api(action, input = {}, signal) {
      const response = await fetch('npm-release/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', body: JSON.stringify(input), signal,
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw Object.assign(new Error(data?.error || 'HTTP ' + response.status), { status: response.status })
      if (!data || (!['stage', 'token'].includes(action) && !data.settings)) throw new Error('Invalid DSH response')
      return data
    }
    function errorText(error, t) {
      if (error.name === 'TimeoutError') return t('连接 DSH 超时，请重试。', 'DSH timed out. Try again.')
      if (error instanceof TypeError) return t('无法连接 DSH，请检查连接后重试。', 'Cannot reach DSH. Check your connection and retry.')
      if ([401, 403].includes(error.status)) return t('DSH 拒绝了访问，请检查会话和插件权限。', 'Access denied. Check your DSH session and plugin permissions.') + ' (HTTP ' + error.status + ')'
      if (error.status === 404) return t('找不到插件接口，请重启 DSH 并检查插件是否已加载。', 'Restart DSH and check that the plugin is loaded.') + ' (HTTP 404)'
      if (error.status === 409) return t('暂存信息已变化或正在处理，请重新查询。', 'This release changed or is in progress. Refresh the list.')
      return error.message
    }

    // 轮询串行执行。保存或取消返回的新快照优先于已发出的状态请求。
    function useStatus() {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const [refreshed, setRefreshed] = useState(false)
      const request = useRef(null)
      function accept(value) {
        request.current?.abort()
        setState(value)
        setError(null)
      }
      async function refresh(manual = false) {
        if (request.current || document.hidden) return
        const controller = new AbortController()
        request.current = controller
        if (manual) { setRefreshing(true); setRefreshed(false) }
        const timeout = setTimeout(() => controller.abort(new DOMException('DSH timeout', 'TimeoutError')), 12000)
        try {
          const value = await api('status', {}, controller.signal)
          if (!controller.signal.aborted) {
            setState(value)
            setError(null)
            if (manual) setRefreshed(true)
          }
        } catch (err) {
          if (controller.signal.aborted && controller.signal.reason?.name !== 'TimeoutError') return
          setError(controller.signal.reason ?? err)
          setState(null)
        } finally {
          clearTimeout(timeout)
          if (request.current === controller) {
            request.current = null
            setRefreshing(false)
          }
        }
      }
      useEffect(() => {
        const run = () => refresh()
        run()
        document.addEventListener('visibilitychange', run)
        return () => {
          document.removeEventListener('visibilitychange', run)
          request.current?.abort()
          request.current = null
        }
      }, [])
      useEffect(() => {
        const timer = setInterval(() => refresh(), error ? 15000 : 1500)
        return () => clearInterval(timer)
      }, [!!error])
      useEffect(() => {
        if (!refreshed) return
        const timer = setTimeout(() => setRefreshed(false), 1500)
        return () => clearTimeout(timer)
      }, [refreshed])
      return { state, error, refreshing, refreshed: refreshed && !error, refresh, accept }
    }

    function button(label, onClick, options = {}, glyph) {
      return h('button', { type: 'button', onClick, ...options }, glyph && icon(glyph), label)
    }
    function dropdown({ className = '', ...props }, choices) {
      return h('span', { className: 'nr-control ' + className },
        h('select', props,
          choices.map(([value, label]) => h('option', { key: value, value }, label))), icon('down', 15))
    }
    function empty(glyph, title, help) {
      return h('div', { className: 'nr-box nr-empty' }, icon(glyph, 28), h('strong', null, title),
        help && h('span', { className: 'nr-help' }, help))
    }
    function metadata(rows) {
      return h('dl', null, rows.filter(([, value]) => value != null && value !== '').flatMap(([label, value]) => [
        h('dt', { key: label }, label), h('dd', { key: label + '-value', className: 'nr-mono' }, String(value)),
      ]))
    }
    function Copy({ t, text, label }) {
      const [result, setResult] = useState('')
      useEffect(() => {
        if (!result) return
        const timer = setTimeout(() => setResult(''), 2500)
        return () => clearTimeout(timer)
      }, [result])
      return h('span', null, button(result === 'ok' ? t('已复制', 'Copied') : label, async () => {
        try { await navigator.clipboard.writeText(text); setResult('ok') }
        catch { setResult('error') }
      }, { title: text, 'aria-live': 'polite' }, result === 'ok' ? 'check' : 'copy'),
      result === 'error' && h('span', { role: 'alert', className: 'nr-help' }, t('请手动复制', 'Copy manually'), h('pre', null, text)))
    }

    function Preferences({ t, settings, locked, ready, dirty, change, reset, save, saving, notice }) {
      const id = useId()
      const invalid = !!settings.tag && !/^\w[\w.-]*$/.test(settings.tag)
      function field(key, glyph, label, hint, choices) {
        const fixed = locked.includes(key)
        const toggle = key === 'interactive'
        const props = {
          id: id + key, 'aria-label': label, 'aria-describedby': id + key + '-help',
          disabled: !ready || fixed || saving,
          onChange: e => change(key, toggle ? e.target.checked : e.target.value),
        }
        const value = settings[key] ?? ''
        return h('div', { className: 'nr-field' },
          h('label', { className: 'nr-field-name', htmlFor: props.id }, icon(glyph, 18),
            h('span', null, h('span', { className: 'nr-row' }, label, fixed && icon('lock', 13)),
              h('span', { className: 'nr-help', id: props.id + '-help' },
                fixed ? t('由 Loader 配置，只读', 'Managed by Loader') : hint),
              key === 'tag' && invalid && h('span', { className: 'nr-help nr-error', role: 'alert' },
                t('仅限字母、数字、下划线、点和短横线，不能以点或短横线开头。', 'Use letters, digits, underscores, dots or hyphens. Start with a letter, digit or underscore.')))),
          choices ? dropdown({ ...props, value }, choices)
            : toggle ? h('input', { ...props, type: 'checkbox', role: 'switch', checked: !!value })
              : h('span', { className: 'nr-control' }, h('input', { ...props, value, placeholder: 'latest',
                spellCheck: false, className: 'nr-mono', 'aria-invalid': invalid, autoComplete: 'off' })))
      }
      return h('form', { className: 'nr-box', onSubmit: e => { e.preventDefault(); if (ready && dirty && !saving && !invalid) save() } },
        field('locale', 'globe', t('工具语言', 'Language'), t('设置工具返回结果的语言', 'Language of tool responses'),
          [['', t('默认', 'Default')], ['zh', '简体中文'], ['en', 'English']]),
        field('tag', 'tag', t('发布标签', 'Distribution tag'), t('默认 dist-tag，例如 latest 或 beta', 'Default dist-tag, e.g. latest or beta')),
        field('access', 'shield', t('访问级别', 'Access'), t('设置新发布包的可见范围', 'Visibility of new packages'),
          [['', t('默认', 'Default')], ['public', t('公开 · public', 'Public')], ['restricted', t('受限 · restricted', 'Restricted')]]),
        field('interactive', 'terminal', t('浏览器授权', 'Browser authorization'),
          t('在交互终端等待双重验证（2FA）', 'Wait for 2FA in an interactive terminal')),
        h('div', { className: 'nr-foot nr-bar' },
          h('span', { className: 'nr-status ' + (notice instanceof Error ? 'nr-error' : dirty ? 'nr-warn' : 'nr-muted'), role: 'status' },
            notice instanceof Error ? errorText(notice, t) : !ready ? t('等待连接', 'Waiting for DSH') :
              dirty ? [h('span', { key: 'dot', className: 'nr-dot' }), t('有未保存的更改', 'Unsaved changes')] :
                h('span', { className: 'nr-status' }, icon('saved', 15, 'nr-ok'), notice ? t('设置已保存', 'Saved') : t('已同步', 'Synced'))),
          h('div', { className: 'nr-actions' },
            dirty && button(t('撤销', 'Discard'), reset, { disabled: saving, className: 'nr-plain' }),
            h('button', { type: 'submit', className: 'nr-primary', disabled: !ready || !dirty || saving || invalid },
              saving ? t('正在保存…', 'Saving…') : t('保存设置', 'Save settings')))))
    }

    function Job({ job, t, accept }) {
      const [canceling, setCanceling] = useState(false)
      const [error, setError] = useState('')
      const phases = {
        starting: t('正在启动', 'Starting'), packing: t('正在打包', 'Packing'), checking: t('发布前检查', 'Checking'),
        publishing: t('正在发布', 'Publishing'), verifying: t('正在核验', 'Verifying'), authorization: t('等待本人授权', 'Awaiting authorization'),
        staged: t('已暂存', 'Staged'), approve: t('正在批准', 'Approving'), reject: t('正在拒绝', 'Rejecting'), exited: t('等待结果', 'Waiting for result'),
      }
      async function cancel() {
        setCanceling(true)
        setError('')
        try { accept(await api('cancel', { id: job.id })) }
        catch (err) { setError(errorText(err, t)); setCanceling(false) }
      }
      return h('article', { className: 'nr-box nr-pad nr-stack nr-job' },
        h('div', { className: 'nr-bar' },
          h('strong', null, job.name + '@' + job.version, job.total > 1 && ' · ' + job.index + '/' + job.total),
          h('span', { role: 'status', className: 'nr-status ' + (job.url ? 'nr-warn' : '') },
            icon(job.url ? 'shield' : 'refresh', 14, job.url ? '' : 'nr-spin'), phases[job.phase] || job.phase,
            !!job.polls && ' · ' + job.polls)),
        h('div', { className: 'nr-help' }, job.registry),
        h('div', { className: 'nr-actions' },
          job.url && !canceling && h('a', { href: job.url, className: 'nr-primary', target: '_blank', rel: 'noreferrer noopener' },
            t('在浏览器中确认 2FA', 'Authorize in browser'), icon('external', 14)),
          button(canceling ? t('正在取消…', 'Canceling…') : t('取消任务', 'Cancel task'), cancel, { disabled: canceling })),
        error && h('span', { className: 'nr-error', role: 'alert' }, error))
    }

    function receiptStatus(status, t) {
      const names = {
        published: t('已发布', 'Published'), staged: t('已暂存', 'Staged'), failed: t('发布失败', 'Failed'),
        rejected: t('已拒绝', 'Rejected'), publishing: t('发布中', 'Publishing'),
        'not-visible': t('待生效', 'Not visible'), 'outcome-unknown': t('结果待核验', 'Unconfirmed'),
        'needs-authorization': t('待授权', 'Needs authorization'), 'authorization-timeout': t('授权超时', 'Authorization timeout'),
      }
      const tone = status === 'published' ? 'ok' : ['failed', 'rejected'].includes(status) ? 'error' : 'warn'
      return h('span', { className: 'nr-badge nr-' + tone, title: status },
        h('span', { className: 'nr-dot' }), names[status] || status)
    }
    function Receipt({ item, t }) {
      const { registry, name, version, tag, stageId, startedAt } = item
      const verify = JSON.stringify({ action: 'verify', registry, package_name: name, version, tag, compare_local: false })
      const time = new Date(startedAt)
      const date = isNaN(time) ? startedAt : time.toLocaleString(t('zh-CN', 'en-US'), { dateStyle: 'medium', timeStyle: 'short' })
      return h('details', { className: 'nr-entry' },
        h('summary', null, icon('box', 19, 'nr-muted'),
          h('span', { className: 'nr-grow' }, h('strong', null, name + '@' + version),
            h('span', { className: 'nr-help' }, [date, tag].filter(Boolean).join(' · '))),
          receiptStatus(item.status, t), icon('down')),
        h('div', { className: 'nr-detail nr-stack' },
          metadata([
            [t('发布源', 'Registry'), registry], [t('开始时间', 'Started'), startedAt], [t('回执 ID', 'Attempt ID'), item.attemptId],
            [t('任务 ID', 'Task ID'), item.taskId], [t('暂存 ID', 'Stage ID'), stageId], [t('完整性', 'Integrity'), item.integrity],
            [t('分类', 'Category'), item.classification], [t('退出码', 'Exit code'), item.exitCode],
            [t('超时', 'Timed out'), item.timedOut ? t('是', 'Yes') : ''],
          ]),
          h('div', { className: 'nr-actions' }, h(Copy, { t, text: verify, label: t('复制核验参数', 'Copy verify arguments') })),
          item.status === 'staged' && h('details', null,
            h('summary', null, t('暂存命令', 'Staging commands')),
            h('pre', null, stageId
              ? ['view', 'download', 'approve', 'reject'].map(op => `npm stage ${op} ${stageId} --registry ${registry}/`).join('\n')
              : 'npm stage list --registry ' + registry + '/'),
            h('p', { className: 'nr-warn' }, t('reject 会永久删除暂存版本。批准后请执行 verify 核验。', 'Reject permanently deletes a staged version. Run verify after approval.')))))
    }
    function History({ t, history, visible }) {
      const [query, setQuery] = useState('')
      const [filter, setFilter] = useState('')
      if (!visible) return null
      if (!history.length) return empty('history', t('暂无发布回执', 'No receipts yet'), t('这里会保留最近 20 条发布记录。', 'The latest 20 receipts will appear here.'))
      const matches = history.filter(item => {
        const group = ['published', 'staged'].includes(item.status) ? item.status :
          ['failed', 'rejected'].includes(item.status) ? 'failed' : 'pending'
        return (!filter || filter === group) && [item.name + '@' + item.version, item.tag, item.registry, item.attemptId, item.taskId]
          .join(' ').toLowerCase().includes(query.trim().toLowerCase())
      })
      const search = t('搜索包名、版本或标签', 'Search packages, versions or tags')
      return h('div', { className: 'nr-stack' },
        h('div', { className: 'nr-row' },
          h('span', { className: 'nr-control nr-search' }, icon('search'),
            h('input', { type: 'search', value: query, 'aria-label': search, placeholder: search, onChange: e => setQuery(e.target.value) })),
          dropdown({ value: filter, className: 'nr-filter', 'aria-label': t('按状态筛选', 'Filter by status'), onChange: e => setFilter(e.target.value) },
            [['', t('全部状态', 'All statuses')], ['published', t('已发布', 'Published')], ['staged', t('已暂存', 'Staged')],
              ['pending', t('待确认', 'Pending')], ['failed', t('失败或拒绝', 'Failed or rejected')]])),
        matches.length ? h('div', { className: 'nr-box' }, matches.map(item => h(Receipt, { t, item, key: item.attemptId })))
          : empty('search', t('没有匹配的回执', 'No matching receipts'), t('请调整搜索内容或筛选条件。', 'Try a different search or filter.')))
    }

    function Review({ t, item, registry, allowed, run, busy }) {
      const [op, decide] = useState('')
      const [confirm, type] = useState('')
      function choose(next) { decide(next); type('') }
      const approve = t('批准并发布', 'Approve and publish')
      const reject = t('永久拒绝', 'Permanently reject')
      const expected = op + ' ' + item.id
      return h('div', { className: 'nr-detail nr-stack' },
        metadata([[t('发布源', 'Registry'), registry], ['dist-tag', item.tag], ['SHA-1', item.shasum]]),
        h('details', null, h('summary', null, t('完整元数据', 'Full metadata')),
          h('pre', null, JSON.stringify(item, null, 2))),
        h('div', { className: 'nr-actions' },
          button(t('下载到宿主机', 'Download to host'), () => run('download', item), { disabled: busy }, 'download'),
          allowed && !op && button(approve, () => choose('approve'), { className: 'nr-primary', disabled: busy }),
          allowed && !op && button(reject, () => choose('reject'), { className: 'nr-error', disabled: busy })),
        !allowed && h('p', { className: 'nr-help' }, t('审批需同时开启发布权限和 permissions.stageManage。', 'Decisions require publishing and permissions.stageManage.')),
        allowed && op && h('div', { className: 'nr-info nr-confirm nr-warn' },
          h('strong', null, op === 'approve' ? t('将向上述源发布此版本。', 'Publish this version to the registry above.')
            : t('将永久删除此暂存版本，无法撤销。', 'This will permanently delete the staged version.')),
          h('label', { className: 'nr-confirm' }, t('核对信息后输入以下内容', 'Review the details and type the following'),
            h('code', null, expected),
            h('input', { autoComplete: 'off', spellCheck: false, disabled: busy, value: confirm, onChange: e => type(e.target.value) })),
          h('div', { className: 'nr-actions' },
            button(op === 'approve' ? approve : reject, () => run(op, item, confirm),
              { className: 'nr-primary', disabled: busy || confirm !== expected }),
            button(t('取消', 'Cancel'), () => choose(''), { disabled: busy }))))
    }

    function Stages({ t, allowed }) {
      const [list, setList] = useState(null)
      const [detail, select] = useState(null)
      const [busy, setBusy] = useState('')
      const [message, report] = useState(null)
      async function run(op, item = {}, confirm) {
        const { id, packageName: name, version, shasum, tag } = item
        const decision = op === 'approve' || op === 'reject'
        setBusy(op)
        report(null)
        try {
          const result = await api('stage', { op, id, name, version, shasum, tag, registry: detail?.registry, confirm })
          if (op === 'list') {
            if (!Array.isArray(result.data)) throw new Error(t('无法读取暂存列表', 'Invalid stage list'))
            setList(result)
            select(null)
          } else if (op === 'view') {
            if (!result.data || result.data.id !== id || result.data.packageName !== name ||
                result.data.version !== version || result.registry !== list.registry) {
              select(null)
              throw new Error(t('暂存项已变化，请重新查询。', 'Staging changed. Refresh the list.'))
            }
            select(result)
          } else if (decision) {
            select(null)
            setList({ ...list, data: list.data.filter(entry => entry.id !== id) })
            report({ tone: result.receiptError ? 'warn' : 'ok',
              text: (op === 'approve' ? t('审批已提交，请执行 verify 核验。', 'Approval submitted. Run verify.') : t('已拒绝暂存版本。', 'Staged version rejected.')) +
                (result.receiptError ? t(' 本地回执未更新，请勿重复操作。', ' Local receipt unchanged. Do not repeat the decision.') : '') })
          } else report({ tone: 'ok', text: result.data })
        } catch (error) {
          if (decision || op === 'list') { select(null); setList(null) }
          report({ tone: 'error', text: errorText(error, t) + (decision
            ? t(' 请重新查询并核验结果，避免重复操作。', ' Refresh and verify before retrying.') : '') })
        } finally { setBusy('') }
      }
      return h('div', { className: 'nr-stack' },
        h('div', { className: 'nr-bar' },
          h('h3', null, t('暂存版本', 'Staged versions'), list && ' · ' + list.data.length),
          button(busy === 'list' ? t('正在查询…', 'Loading…') : list ? t('刷新列表', 'Refresh list') : t('查询暂存列表', 'Load staged releases'),
            () => run('list'), { disabled: !!busy, className: list ? '' : 'nr-primary' }, 'refresh')),
        list && !detail && h('div', { className: 'nr-help' }, list.registry),
        busy && busy !== 'list' && h('span', { className: 'nr-status nr-muted', role: 'status' }, icon('refresh', 15, 'nr-spin'),
          ['approve', 'reject'].includes(busy) ? t('正在提交，如需授权请查看当前任务。', 'Submitting. Check the active task for authorization.')
            : t('正在处理…', 'Working…')),
        message && h('p', { role: message.tone === 'error' ? 'alert' : 'status', className: 'nr-info nr-' + message.tone }, message.text),
        !list && !message && empty('layers', t('审阅暂存版本', 'Review staged releases'),
          t('查询后可查看包详情、下载到宿主机或处理审批。', 'Load the list to inspect, download or review packages.')),
        list && (!list.data.length ? empty('layers', t('暂无暂存版本', 'No staged releases'))
          : h('div', { className: 'nr-box' }, list.data.map(item => {
            const open = item.id === detail?.data.id
            return h('div', { className: 'nr-entry', key: item.id },
              h('button', { type: 'button', className: 'nr-item', disabled: !!busy, 'aria-expanded': open,
                onClick: () => {
                  report(null)
                  if (open) select(null)
                  else run('view', item)
                } },
              icon('box', 19, 'nr-muted'),
              h('span', { className: 'nr-grow' }, h('strong', null, item.packageName + '@' + item.version),
                h('span', { className: 'nr-help' }, item.id)), icon('down')),
              open && h(Review, { t, item: detail.data, registry: detail.registry, allowed, run, busy: !!busy }))
          }))))
    }

    function publishAttributes(publish, t) {
      return 'bypass_2fa=' + (publish.bypass2fa === true ? 'true' : publish.bypass2fa === false ? 'false' : '?') +
        ' · ' + (publish.canWrite ? t('包写入 ✓', 'package write ✓') : t('包写入 ✗', 'package write ✗')) +
        ' · ' + (publish.expiry ? t('到期 ', 'expires ') + publish.expiry : t('无到期时间', 'no expiry')) +
        (publish.coversAllPackages ? t(' · 范围：全部包', ' · scope: all packages') : ' · ' + t('范围：', 'scope: ') + (publish.scopes || []).join(', '))
    }

    function publishReason(reason, status, t) {
      const map = {
        denied: t('发布源未授权读取 Token 列表（HTTP ' + (status ?? '401/403') + '）', 'the registry denied reading the token list (HTTP ' + (status ?? '401/403') + ')'),
        unsupported: t('发布源不支持查询 Token 列表', 'the registry does not expose a token list'),
        network: t('查询 Token 属性时网络不可达', 'the network was unreachable while reading token attributes'),
        http: t('查询 Token 列表失败（HTTP ' + status + '）', 'the token list request failed (HTTP ' + status + ')'),
        invalid: t('Token 列表响应无法解析', 'the token list response could not be parsed'),
        unmatched: t('Token 列表里没有找到当前 Token', 'the current token was not found in the token list'),
        truncated: t('Token 数量过多，返回的列表未包含当前 Token', 'too many tokens; the returned list did not include the current token'),
        ambiguous: t('Token 列表里有多个条目的掩码与当前 Token 相同', 'several token entries share the current token mask'),
        unavailable: t('未能查询 Token 属性', 'token attributes could not be inspected'),
        'bypass-unknown': t('发布源未返回 bypass_2fa 属性', 'the registry did not return the bypass_2fa attribute'),
      }
      return map[reason] || t('原因未知', 'unknown reason')
    }

    function publishReadiness(publish, t) {
      const attributes = publish.matched ? publishAttributes(publish, t) + '；' : ''
      if (publish.readiness === 'ready') {
        return attributes + t('可非交互发布：Token 具备包写入权限并开启了 bypass_2fa=true。发布仍需该 Token 的包范围覆盖目标包。',
          'Ready for non-interactive publishing: the token has package write permission and bypass_2fa=true. Its scope must still cover the target package.')
      }
      if (publish.readiness === 'needs-2fa') {
        return attributes + t('发布就绪：否。Token 未开启 bypass_2fa（false）；在要求写入类 2FA 的账号上，非交互发布会触发 OTP 挑战（EOTP）。请更换支持绕过 2FA 的 Token，或改用交互模式。',
          'Ready to publish: no. bypass_2fa=false; on accounts that require 2FA for writes, non-interactive publishing triggers an OTP challenge (EOTP). Use a token with 2FA bypass or interactive mode.')
      }
      if (publish.readiness === 'blocked') {
        const why = publish.reason === 'revoked' ? t('Token 已被吊销', 'the token is revoked')
          : publish.reason === 'expired' ? t('Token 已于 ' + publish.expiry + ' 过期', 'the token expired at ' + publish.expiry)
            : publish.reason === 'no-write' ? t('Token 缺少 package 写入权限', 'the token lacks package write permission')
              : t('Token 属性校验未通过', 'token checks failed')
        return attributes + t('不可发布：', 'Cannot publish: ') + why + t('。', '.') +
          (publish.bypass2fa === false ? t(' 该 Token 也未开启 bypass_2fa。', ' bypass_2fa is also false.') : '')
      }
      return (publish.matched ? attributes : '') + t('无法核对发布就绪状态（', 'Publish readiness could not be verified (') +
        publishReason(publish.reason, publish.status, t) +
        t('）。身份验证通过不等于可非交互发布：这不代表 Token 一定不能发布，仍可能被 2FA（EOTP）或权限拦截，请以实际发布结果为准。',
          '). A verified identity does not mean the token is ready for non-interactive publishing: it may still be blocked by 2FA (EOTP) or permissions; rely on the actual publish result.')
    }

    function tokenAccessLine(result, t) {
      if (!result) return ''
      if (result.code !== 'verified') return t('Token 属性未核对：身份验证未通过。', 'Token attributes not checked: identity verification did not pass.')
      const publish = result.publish
      if (!publish) return t('Token 属性未核对。', 'Token attributes not checked.')
      if (!publish.matched) return t('Token 属性未核对：', 'Token attributes unavailable: ') + publishReason(publish.reason, publish.status, t)
      const label = publish.readiness === 'ready' ? t('可非交互发布', 'ready')
        : publish.readiness === 'needs-2fa' ? t('未开启 bypass_2fa，可能触发 2FA', 'bypass_2fa=false, 2FA risk')
          : publish.readiness === 'blocked' ? (publish.reason === 'revoked' ? t('已吊销', 'revoked')
            : publish.reason === 'expired' ? t('已过期', 'expired') : t('缺少包写入权限', 'no package write'))
            : t('发布就绪未知', 'publish readiness unknown')
      return publishAttributes(publish, t) + ' · ' + label
    }

    function tokenMessage(result, t) {
      const messages = {
        unsafe: t('仅支持开启严格 TLS 校验的 HTTPS 发布源，不能使用安装镜像。', 'Use a non-mirror HTTPS registry with strict TLS verification.'),
        loader: t('Loader 已指定 credentialRef。请在 DSH 中管理该凭据。', 'Loader sets credentialRef. Manage that credential in DSH.'),
        oidc: t('Loader 已启用 OIDC，发布时不使用静态 Token。', 'Loader uses OIDC instead of static tokens.'),
        unavailable: t('当前宿主不支持凭据管理。请检查 DSH 凭据服务。', 'Check that DSH supports credential storage.'),
        store: t('无法读写 DSH 凭据，请检查凭据服务后重新加载。', 'Cannot access DSH credentials. Check the service and reload.'),
        format: t('Token 格式有误。请仅粘贴密钥，不要包含 Bearer 或整行 npmrc。', 'Paste only the token, without Bearer or the npmrc entry.'),
        name: t('请使用简短的名称，勿在名称里填写密钥。', 'Choose a short name without any secrets.'),
        duplicate: t('名称或 Token 已存在。', 'That name or token is already saved.'),
        changed: t('发布源或凭据已变化，请重新加载。', 'The registry or credential changed. Reload the list.'),
        network: t('连接失败，请检查网络、代理和 TLS 证书。', 'Check the connection, proxy and TLS certificates.'),
        configuration: t('请检查 npm 配置和 TLS 校验。自定义 CA 请在 Loader 中指定绝对路径。', 'Check npm and TLS settings. Specify a custom CA by absolute path in Loader.'),
        unexpected: t('发布源未返回有效的账号信息。', 'The registry did not return a valid account.'),
        verified: t('身份验证通过', 'Identity verified') + (result.username ? ' · ' + result.username : '') +
          (result.publish ? ' — ' + publishReadiness(result.publish, t) : ''),
        saved: t('已保存到 DSH 凭据库。', 'Saved to DSH credentials.'),
        activated: t('已启用，下次操作生效。', 'Active from the next operation.'),
        disabled: t('已停用，将按原有配置读取凭据。', 'Disabled. Normal credential resolution resumes.'),
        removed: t('已从本机移除。远端 Token 仍由发布源管理。', 'Removed locally. The remote token is unchanged.'),
      }
      if (result.code === 'rejected') {
        const reason = result.status === 401 ? t('身份验证失败，请检查 Token 是否正确或已过期。', 'Check for an invalid or expired token.')
          : result.status === 403 ? t('发布源拒绝身份查询，请检查权限或访问限制。', 'The registry denied this identity request. Check access restrictions.')
            : t('发布源无法验证身份。', 'The registry could not verify the identity.')
        return reason + ' (HTTP ' + result.status + ')'
      }
      return messages[result.code] || t('操作失败，请重新加载并重试。', 'Reload and try again.')
    }

    function Tokens({ t }) {
      const [data, setData] = useState(null)
      const [editor, setEditor] = useState(null)
      const [removing, askRemove] = useState(null)
      const [busy, setBusy] = useState('list')
      const [notice, notify] = useState(null)
      const [filled, setFilled] = useState(false)
      const [checks, setChecks] = useState({})
      const secret = useRef(null)
      const inputId = useId()
      function edit(item) {
        setEditor(item)
        setFilled(false)
        askRemove(null)
        notify(null)
      }
      async function run(op, payload = {}, signal) {
        setBusy(op)
        notify(null)
        try {
          const result = await api('token', { op, registry: data?.registry, ...payload }, signal)
          if (signal?.aborted) return
          if (result.code) {
            if (result.code === 'changed') { edit(null); setData(null) }
            if (op === 'test' && payload.id) setChecks(prev => ({ ...prev, [payload.id]: result }))
            notify({ ...result, ok: result.code === 'verified', id: payload.id })
            return
          }
          setData(result)
          if (op === 'list') {
            setChecks({})
            // 列表本身不依赖网络；加载后逐条后台核对属性，失败时该行保持「未核对」。
            for (const item of result.items) {
              api('token', { op: 'test', registry: result.registry, id: item.id }, signal)
                .then(check => { if (!signal?.aborted && check?.code) setChecks(prev => ({ ...prev, [item.id]: check })) })
                .catch(() => {})
            }
          }
          edit(!result.items.length && result.writable && !result.locked ? { name: '' } : null)
          const code = { save: 'saved', activate: 'activated', disable: 'disabled', remove: 'removed' }[op]
          if (code) notify({ code, ok: true })
        } catch (err) {
          if (!signal?.aborted) notify({ text: errorText(err, t) })
        } finally { if (!signal?.aborted) setBusy('') }
      }
      useEffect(() => {
        const controller = new AbortController()
        run('list', {}, controller.signal)
        return () => controller.abort()
      }, [])

      const feedback = notice && h('div', {
        className: 'nr-info nr-token-result ' + (notice.ok ? (notice.publish && notice.publish.readiness !== 'ready' ? 'nr-warn' : 'nr-ok') : 'nr-error'),
        role: notice.ok ? 'status' : 'alert',
      }, icon(notice.ok && (!notice.publish || notice.publish.readiness === 'ready') ? 'saved' : 'alert'), notice.text || tokenMessage(notice, t))
      if (!data) return h('div', { className: 'nr-stack' }, feedback, busy
        ? h('span', { className: 'nr-status nr-muted' }, icon('refresh', 16, 'nr-spin'), t('正在读取凭据状态…', 'Checking credential storage…'))
        : button(t('重新加载', 'Reload'), () => run('list'), {}, 'refresh'))

      const active = data.items.find(item => item.id === data.active)
      const locked = data.locked || (!data.writable && 'unavailable')
      const canEnter = window.isSecureContext && !locked
      const disabled = !!busy
      const test = t('测试连接', 'Test token')
      const cancel = button(t('取消', 'Cancel'), () => edit(null), { disabled })
      const reload = t('重新加载', 'Reload')
      const note = (glyph, text) => h('div', { className: 'nr-row nr-muted nr-token-note' }, icon(glyph), text)
      return h('div', { className: 'nr-stack' },
        h('div', { className: 'nr-bar nr-token-head' },
          h('div', { className: 'nr-token-icon' }, icon('shield', 21)),
          h('div', { className: 'nr-grow' },
            h('h3', null, t('绑定的发布源', 'Bound registry')),
            h('span', { className: 'nr-help' }, data.registry)),
          !editor && button(null, () => run('list'), { className: 'nr-plain', title: reload, 'aria-label': reload, disabled }, 'refresh')),
        locked ? h('div', { className: 'nr-info nr-warn' }, tokenMessage({ code: locked }, t))
          : !canEnter && h('div', { className: 'nr-info nr-warn' }, t('请在本机 DSH 或 HTTPS 页面录入 Token。', 'Enter tokens in local DSH or over HTTPS.')),
        editor && canEnter && h('div', { className: 'nr-box' },
          h('div', { className: 'nr-pad nr-stack' },
            h('h3', null, editor.id ? t('替换 Token', 'Replace token') : t('添加发布 Token', 'Add a publishing token')),
            h('label', { className: 'nr-token-label' }, t('名称', 'Name'),
              h('input', { value: editor.name, maxLength: 32, autoComplete: 'off', disabled,
                placeholder: t('例如，个人发布或团队项目', 'Personal or team project'),
                onChange: e => { setEditor({ ...editor, name: e.target.value }); notify(null) } })),
            h('div', { className: 'nr-token-label' },
              h('label', { htmlFor: inputId }, editor.id ? t('新 Token', 'New token') : 'npm Token'),
              h('input', { ref: secret, id: inputId, type: 'password', autoComplete: 'new-password',
                placeholder: t('粘贴 Token，不含 Bearer 前缀', 'Paste token without Bearer'), disabled,
                spellCheck: false, autoCapitalize: 'none',
                onChange: e => { setFilled(!!e.target.value.trim()); notify(null) } })),
            note('lock', t('密钥由 DSH 凭据库保存，保存后无法在此查看。', 'Stored by DSH. Saved tokens cannot be revealed here.')),
            editor.id && h('div', { className: 'nr-info nr-warn' }, t('会覆盖本机记录，保留原启用状态。', 'Replaces the local value and preserves its active status.')),
            feedback),
          h('div', { className: 'nr-foot nr-bar' },
            button(busy === 'test' ? t('测试中…', 'Testing…') : test, () => run('test', { token: secret.current.value }),
              { disabled: disabled || !filled }, 'activity'),
            h('div', { className: 'nr-actions' },
              data.items.length > 0 && cancel,
              button(busy === 'save' ? t('保存中…', 'Saving…') : editor.id ? t('确认替换', 'Replace')
                : !active ? t('保存并启用', 'Save and enable') : t('保存 Token', 'Save token'),
              () => run('save', { id: editor.id, name: editor.name, token: secret.current.value, activate: !active }),
              { className: 'nr-primary', disabled: disabled || !filled || !editor.name.trim() })))),
        !editor && h('div', { className: 'nr-bar' },
          h('h3', null, t('已保存的 Token', 'Saved tokens'), ' · ' + data.items.length),
          canEnter && button(t('添加 Token', 'Add token'), () => edit({ name: '' }), { disabled, className: 'nr-primary' }, 'plus')),
        !editor && !notice?.id && feedback,
        !editor && data.items.length > 0 && h('div', { className: 'nr-box' }, data.items.map(item => {
          const enabled = !data.locked && data.active === item.id
          const id = item.id
          return h('div', { key: id, className: 'nr-token-row' },
            h('div', { className: 'nr-row' }, icon('tokens', 19, 'nr-muted'),
              h('div', { className: 'nr-grow' },
                h('div', { className: 'nr-row nr-token-title' }, h('strong', null, item.name),
                  enabled && h('span', { className: 'nr-badge nr-ok' }, icon('check', 13), t('已启用', 'Active'))),
                h('span', { className: 'nr-help' }, t('更新于 ', 'Updated '), new Date(item.updated).toLocaleDateString(t('zh-CN', 'en-US'))),
                checks[id] && h('span', { className: 'nr-help' }, tokenAccessLine(checks[id], t)))),
            removing === id ? h('div', { className: 'nr-info nr-warn nr-confirm' },
              t('仅移除此设备上的记录，不会吊销 npm 端的 Token。', 'Remove the local entry only. This does not revoke it on npm.'),
              h('div', { className: 'nr-actions' }, cancel,
                button(t('确认移除', 'Remove locally'), () => run('remove', { id, confirm: 'remove ' + id }), { disabled, className: 'nr-error' })))
              : h('div', { className: 'nr-actions' },
                !data.locked && button(test, () => run('test', { id }), { disabled }, 'activity'),
                !locked && button(enabled ? t('停用', 'Disable') : t('启用', 'Enable'), () => run(enabled ? 'disable' : 'activate', { id }), { disabled }),
                canEnter && button(t('替换', 'Replace'), () => edit(item), { disabled }),
                data.writable && button(t('移除', 'Remove'), () => { askRemove(id); notify(null) }, { disabled, className: 'nr-plain nr-error' })),
            notice?.id === id && feedback)
        })),
        busy === 'test' && !editor && h('span', { className: 'nr-status' }, icon('refresh', 15, 'nr-spin'), t('正在验证身份…', 'Verifying identity…')),
        note('activity', t('测试会核对账号身份与 Token 属性（bypass_2fa、包写入权限、到期时间），不上传包；身份验证通过不等于可非交互发布。',
          'Tests check identity and token attributes (bypass_2fa, package write permission, expiry) without uploading. A verified identity does not mean the token is ready for non-interactive publishing.')),
        !locked && note('shield', t('启用后优先于 npmrc 和环境变量。停用或移除后恢复原有配置。', 'Active tokens take priority over npmrc and environment variables. Disabling or removing restores normal lookup.')))
    }

    function Settings() {
      const { state, error, refreshing, refreshed, refresh, accept } = useStatus()
      const [tab, navigate] = useState('preferences')
      const [edits, edit] = useState({})
      const [saving, setSaving] = useState(false)
      const [notice, notify] = useState(null)
      const locked = state?.locked ?? []
      const current = { locale: '', tag: '', access: '', interactive: false, ...state?.settings }
      const changes = Object.fromEntries(Object.entries(edits).filter(([key]) => !locked.includes(key)))
      const settings = { ...current, ...changes }
      const dirty = Object.keys(changes).some(key => changes[key] !== current[key])
      const en = settings.locale ? settings.locale === 'en' : english()
      const t = (zh, enText) => en ? enText : zh
      const jobs = state?.jobs ?? []
      const history = state?.history ?? []
      const tabs = [
        ['preferences', t('发布设置', 'Settings')],
        ['tokens', t('Token 管理', 'Tokens')],
        ['layers', t('暂存管理', 'Staging')],
        ['history', t('发布回执', 'Receipts')],
      ]
      function change(key, value) {
        const update = { ...changes, [key]: value }
        if (value === current[key]) delete update[key]
        edit(update)
        notify(null)
      }
      async function save() {
        setSaving(true)
        try {
          const saved = await api('settings', { ...state.settings, ...changes })
          accept(saved)
          edit({})
          notify(true)
        } catch (err) { notify(err) }
        finally { setSaving(false) }
      }
      const refreshLabel = error ? t('重试', 'Retry') : t('刷新状态', 'Refresh')
      return h('section', { className: 'nr-panel', lang: en ? 'en' : 'zh-CN' },
        h('style', null, styles),
        h('header', { className: 'nr-row nr-head' },
          mark(),
          h('div', { className: 'nr-grow' }, h('h2', null, t('npm 发布', 'npm release')),
            h('div', { className: 'nr-status nr-access nr-muted' },
              state ? h('span', { className: 'nr-status ' + (state.publish ? 'nr-ok' : '') },
                h('span', { className: 'nr-dot' }), state.publish ? t('发布已开启', 'Publishing on') : t('发布已关闭', 'Publishing off'))
                : error ? t('权限状态未知', 'Permissions unknown') : t('正在连接 DSH…', 'Connecting to DSH…'),
              state && h('span', { className: 'nr-divider' }),
              state && (state.manage && state.publish ? t('已开启暂存审批', 'Approval enabled') : t('暂存只读', 'View only')))),
          button(h('span', { className: 'nr-refresh-label' }, refreshed ? t('刷新完成', 'Updated') : refreshLabel), () => refresh(true), {
            disabled: refreshing || !state && !error, title: refreshLabel, 'aria-label': refreshLabel, 'aria-busy': refreshing,
          }, refreshed ? 'check' : 'refresh')),
        error && h('div', { className: 'nr-info nr-warn nr-row', role: 'alert' }, icon('alert', 18),
          h('div', null, h('strong', null, t('无法读取发布状态', 'Cannot read release status')),
            h('p', null, errorText(error, t)))),
        jobs.length > 0 && h('div', null,
          h('h3', { className: 'nr-task-heading' }, t('当前任务', 'Active tasks'), ' · ' + jobs.length),
          jobs.map(job => h(Job, { key: job.id, job, t, accept }))),
        h('div', { className: 'nr-nav', role: 'group', 'aria-label': t('发布管理', 'Release management') },
          tabs.map(([key, label]) => h('button', { key, type: 'button', 'aria-pressed': tab === key, disabled: !state && key !== 'preferences', onClick: () => navigate(key) },
            icon(key, 17), label,
            key === 'preferences' && dirty && h('span', { className: 'nr-dot nr-warn', title: t('未保存', 'Unsaved') }),
            key === 'history' && !!history.length && h('span', { className: 'nr-count' }, history.length)))),
        tab === 'preferences' && h(Preferences, {
          t, settings, locked, dirty, ready: !!state, change, save, saving, notice, reset: () => { edit({}); notify(null) },
        }),
        tab === 'preferences' && state && !jobs.length && h('div', null,
          h('h3', { className: 'nr-task-heading' }, t('当前任务', 'Active tasks')),
          h('div', { className: 'nr-box nr-pad nr-bar' },
            h('span', { className: 'nr-row nr-muted' }, icon('activity', 19), t('暂无进行中的任务', 'No active tasks')),
            h(Copy, { t, text: '/npm-release status', label: t('复制状态命令', 'Copy status command') }))),
        state && tab === 'tokens' && h(Tokens, { t }),
        state && h('div', { hidden: tab !== 'layers' }, h(Stages, { t, allowed: state.publish && state.manage })),
        state && h(History, { t, history, visible: tab === 'history' }))
    }
    return { inject: ['slots'], apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'npm-release', order: 35, label: () => english() ? 'npm release' : 'npm 发布',
      }, Settings))
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon', id: 'npm-release',
      }, ({ size = 16 }) => icon('box', size)))
    } }
  },
})
