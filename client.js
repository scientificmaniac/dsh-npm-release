/* DSH Web 模块。仅显示同源、经过宿主鉴权的实时数据。 */
window.__ModuleLoader__.load({
  id: 'dsh-npm-release',
  factory(require) {
    const { createElement: h, useState, useEffect } = require('react')
    const english = () => document.documentElement.lang.startsWith('en')
    async function api(action, input = {}) {
      const response = await fetch('npm-release/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        credentials: 'same-origin', cache: 'no-store', body: JSON.stringify(input),
      })
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'HTTP ' + response.status)
      return response.json()
    }
    const grid = { display: 'grid', gap: 12, maxWidth: 620, padding: 16, lineHeight: 1.5 }
    const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }
    function Settings() {
      const [state, setState] = useState({})
      const [draft, edit] = useState(null)
      const [notice, notify] = useState('')
      const [stages, setStages] = useState([])
      const [detail, select] = useState(null)
      const [busy, setBusy] = useState(false)
      const [message, report] = useState('')
      async function stage(op, item = {}) {
        const { id, packageName: name, version, shasum, tag } = item
        const decision = ['approve', 'reject'].includes(op)
        let confirm
        if (decision) {
          const warning = op === 'reject' ? t('永久删除', 'Permanently delete') : t('批准并发布', 'Approve and publish')
          confirm = window.prompt(warning + ' ' + name + '@' + version + '\n' + detail.registry + '\n' + t('请输入 ', 'Type ') + op + ' ' + id)
          if (confirm !== op + ' ' + id) return
        }
        setBusy(true)
        report(decision ? t('如需授权，请查看当前任务。', 'Check active tasks for authorization.') : '')
        try {
          const result = await api('stage', { op, id, name, version, shasum, tag, registry: detail?.registry, confirm })
          if (op === 'list') {
            setStages(result.data)
            select(null)
            report(result.registry + ' · ' + result.data.length)
          } else if (op === 'view') select(result)
          else if (decision) {
            select(null)
            setStages(list => list.filter(entry => entry.id !== id))
            report((op === 'approve' ? t('审批已提交，请执行 verify。', 'Approval submitted. Run verify.') : t('已拒绝', 'Rejected')) +
              (result.receiptError ? t(' 本地回执未更新，请勿重复操作。', ' Local receipt unchanged. Do not repeat the decision.') : ''))
          } else report(result.data)
        } catch (error) { report(error.message) }
        finally { setBusy(false) }
      }
      const settings = draft || state.settings || {}
      const en = settings.locale ? settings.locale === 'en' : english()
      const t = (zh, enText) => en ? enText : zh
      useEffect(() => {
        let live = true
        async function refresh() {
          if (document.hidden) return
          try {
            const value = await api('status')
            if (live) setState(value)
          } catch (error) { if (live) setState({ error: error.message }) }
        }
        refresh()
        const timer = setInterval(refresh, 1500)
        return () => { live = false; clearInterval(timer) }
      }, [])
      function field(label, key, choices) {
        const props = { disabled: state.locked?.includes(key), value: settings[key] ?? '', onChange: e => { edit({ ...settings, [key]: e.target.value }); notify('') } }
        return h('label', { style: row }, label, choices
          ? h('select', props, ...choices.map(value => h('option', { key: value, value }, value || t('默认', 'Default'))))
          : h('input', { ...props, placeholder: 'latest', pattern: '[A-Za-z0-9_][A-Za-z0-9_.-]*' }))
      }
      return h('section', { style: grid },
        h('h2', null, t('npm 发布', 'npm release')),
        state.error ? h('div', { role: 'alert' }, state.error) : null,
        h('div', null, t('发布权限', 'Publish') + ' · ' + (state.publish ? t('已开启', 'Enabled') : t('未开启', 'Disabled'))),
        h('small', null, t('Loader 配置优先，已配置的选项在此只读。', 'Loader settings take priority. Configured fields are read-only.')),
        field(t('工具语言', 'Language'), 'locale', ['', 'zh', 'en']),
        field('dist-tag', 'tag'),
        field(t('访问级别', 'Access'), 'access', ['', 'public', 'restricted']),
        h('label', { style: row }, t('使用交互终端等待浏览器授权', 'Wait for browser authorization in a PTY'),
          h('input', { type: 'checkbox', disabled: state.locked?.includes('interactive'), checked: !!settings.interactive, onChange: e => edit({ ...settings, interactive: e.target.checked }) })),
        h('div', { style: row }, h('button', { disabled: !draft, onClick: async () => {
          try {
            const saved = await api('settings', draft)
            setState(saved); edit(null); notify(t('设置已保存', 'Saved'))
          } catch (error) { notify(error.message) }
        } }, t('保存默认值', 'Save defaults')), h('span', { role: 'status' }, notice)),
        h('h3', null, t('当前任务', 'Active tasks')),
        !state.jobs?.length && h('div', null, t('暂无任务。使用 /npm-release status 查看上次发布。', 'No tasks. Use /npm-release status for the last attempt.')),
        ...(state.jobs ?? []).map(job => h('article', { key: job.id, style: { ...grid, border: '1px solid currentColor', borderRadius: 8 } },
          h('strong', null, `${job.name}@${job.version} · ${job.index}/${job.total}`),
          h('div', null, job.registry),
          h('div', { role: 'status' }, job.phase + (job.polls ? ' · ' + job.polls : '')),
          h('div', { style: row },
            job.url && h('a', { href: job.url, rel: 'noreferrer noopener', target: '_blank' }, t('在浏览器中确认 2FA', 'Authorize in browser')),
            h('button', { onClick: () => api('cancel', { id: job.id }).catch(error => notify(error.message)) }, t('取消', 'Cancel'))))),
        h('h3', null, t('暂存管理', 'Staged releases')),
        h('button', { disabled: busy, onClick: () => stage('list') }, t('查询暂存列表', 'Refresh staged releases')),
        h('div', { role: 'status' }, message),
        ...stages.map(item => h('button', { key: item.id, disabled: busy, onClick: () => stage('view', item) },
          item.packageName + '@' + item.version + ' · ' + item.id)),
        detail && h('section', null, detail.registry,
          h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, JSON.stringify(detail.data, null, 2)),
          h('button', { disabled: busy, onClick: () => stage('download', detail.data) }, t('下载到 Host', 'Download to host')),
          state.publish && state.manage ? h('div', { style: row },
            h('button', { disabled: busy, onClick: () => stage('approve', detail.data) }, t('批准并发布', 'Approve and publish')),
            h('button', { disabled: busy, onClick: () => stage('reject', detail.data) }, t('永久拒绝', 'Permanently reject')))
            : h('small', null, t('审批需要启用发布和 permissions.stageManage', 'Decisions require publishing and permissions.stageManage'))),
        h('h3', null, t('最近发布回执', 'Recent receipts')),
        ...(state.history ?? []).map(item => h('details', { key: item.attemptId },
          h('summary', null, `${item.name}@${item.version} · ${item.status}`),
          h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
            [item.startedAt, item.registry, item.attemptId, item.integrity, item.classification,
              item.exitCode != null ? 'exit ' + item.exitCode : '', item.timedOut ? 'timeout' : ''].filter(Boolean).join('\n')),
          h('button', { onClick: () => navigator.clipboard.writeText(JSON.stringify({
            action: 'verify', registry: item.registry, package_name: item.name, version: item.version, tag: item.tag, compare_local: false,
          })).then(() => notify(t('已复制', 'Copied'))).catch(error => notify(error.message)) }, t('复制核验参数', 'Copy verify arguments')),
          item.status === 'staged' && h('pre', null, item.stageId
            ? ['view', 'download', 'approve', 'reject'].map(op => `npm stage ${op} ${item.stageId} --registry ${item.registry}/`).join('\n')
            : 'npm stage list --registry ' + item.registry + '/'))),
        h('small', null, t('reject 永久删除暂存版本，须本人确认。', 'Reject permanently deletes a staged version. Review it first.')),
        h('small', null, t('暂存版本需本人确认。随后执行 verify 核实版本。', 'For staged versions, approve in settings or the terminal, then verify.')))
    }
    return { inject: ['slots'], apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'npm-release', order: 35, label: () => english() ? 'npm release' : 'npm 发布',
      }, Settings))
    } }
  },
})
