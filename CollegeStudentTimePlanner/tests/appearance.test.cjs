const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-appearance-'))
after(() => fs.rmSync(output, { recursive: true, force: true }))
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc')
const compiled = spawnSync(process.execPath, [compiler, '--project', 'tsconfig.appearance.json', '--noEmit', 'false', '--outDir', output], { cwd: root, encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)

function runtime(allowCloud = false) {
  const storage = new Map()
  const files = new Set()
  const removed = []
  const switches = []
  const requests = []
  const invalidated = []
  const flags = { writeFailure: false, imageFailure: false, tabFailure: false, writes: 0, sessions: 0, route: 'pages/index/index' }
  let chosen
  let definition
  let tabState = {}
  const fileSystem = {
    accessSync: name => { if (!files.has(name)) throw new Error('missing') },
    saveFile: options => {
      if (flags.imageFailure) return options.fail({})
      files.add(options.filePath)
      options.success({ savedFilePath: options.filePath })
    },
    unlink: options => { removed.push(options.filePath); files.delete(options.filePath) }
  }
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    request: options => {
      if (!allowCloud) throw new Error('Local appearance must work offline')
      requests.push(options)
    },
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getStorageSync: key => storage.has(key) ? structuredClone(storage.get(key)) : '',
    setStorageSync: (key, value) => {
      if (flags.writeFailure) throw new Error('full')
      flags.writes++
      storage.set(key, structuredClone(value))
    },
    getFileSystemManager: () => fileSystem,
    chooseImage: options => { chosen = options },
    switchTab: options => {
      switches.push(options.url)
      if (flags.tabFailure) return options.fail({})
      flags.route = options.url.slice(1)
      options.success({})
    },
    showToast: () => {},
    login: () => { throw new Error('Appearance must work offline') }
  }
  const modules = new Map()
  function load(relative) {
    const filename = path.resolve(output, relative)
    if (filename === path.join(output, 'config/api-env.js')) return { API_ENV: {
      developmentBaseUrl: 'https://planner.example', releaseBaseUrl: 'https://planner.example'
    } }
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Promise, Error, Date, Set, WeakMap,
      getCurrentPages: () => [{ route: flags.route, selectComponent: () => ({ setData: data => { tabState = { ...tabState, ...data } } }) }],
      getApp: () => ({ ensureSession: async () => { flags.sessions++; return { accessToken: 'test-session' } },
        invalidateSession: token => { invalidated.push(token) } }),
      Component: value => { definition = value },
      require: name => load(path.relative(output, path.resolve(path.dirname(filename), name + '.js')))
    }, { filename })
    return module.exports
  }
  function component(relative) {
    load(relative)
    const instance = { ...definition.methods, data: structuredClone(definition.data),
      setData(data) { Object.assign(this.data, data) } }
    const hooks = definition
    return { instance, attach: () => hooks.lifetimes?.attached?.call(instance),
      detach: () => hooks.lifetimes?.detached?.call(instance),
      show: () => hooks.pageLifetimes?.show?.call(instance) }
  }
  const appearance = load('utils/appearance.js')
  const navigation = load('utils/navigation.js')
  return { appearance, changes: load('utils/local-changes.js'), cloud: load('utils/appearance-cloud.js'), navigation, themes: load('utils/theme.js'),
    storage, files, removed, switches, requests, invalidated, flags, wx, component,
    get chooser() { return chosen }, get tabState() { return tabState } }
}
const event = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } })
const flush = () => new Promise(resolve => setImmediate(resolve))

test('外观设置离线保存并恢复，拒绝越界数值及外部图片地址', () => {
  const r = runtime()
  const a = r.appearance
  const original = a.loadAppearance()
  assert.equal(original.background, 'theme')
  a.saveAppearance({ ...original, theme: 'sage', brightness: 0, transparency: 100 })
  assert.equal(a.loadAppearance().theme, 'sage')
  assert.equal(a.loadAppearance().transparency, 100)
  const saved = JSON.stringify(r.storage.get(a.APPEARANCE_KEY))
  for (const change of [{ brightness: -1 }, { brightness: 101 }, { transparency: NaN }, { transparency: 1.5 },
    { blur: -1 }, { blur: 31 }, { blur: 2.5 }, { uiTransparency: -1 }, { uiTransparency: 101 }, { uiTransparency: 1.5 },
    { uiBlur: -1 }, { uiBlur: 31 }, { uiBlur: 0.5 },
    { background: 'unknown' }, { background: 'image', imagePath: 'https://example.com/photo.jpg' },
    { background: 'image', imagePath: 'wxfile://usr/avatar.jpg' }]) {
    assert.throws(() => a.saveAppearance({ ...original, ...change }))
    assert.equal(JSON.stringify(r.storage.get(a.APPEARANCE_KEY)), saved)
  }
})

test('背景图片先持久化，重开恢复；替换成功后清理旧图片', async () => {
  const r = runtime()
  const first = await r.appearance.saveBackgroundImage('/temp/first.png')
  assert.ok(first.imagePath.endsWith('.png'))
  assert.ok(r.files.has(first.imagePath))
  assert.equal(r.appearance.loadAppearance().imagePath, first.imagePath)
  const second = await r.appearance.saveBackgroundImage('/temp/second.jpg')
  assert.notEqual(first.imagePath, second.imagePath)
  assert.ok(!r.files.has(first.imagePath))
  assert.ok(r.files.has(second.imagePath))
  assert.equal(r.appearance.loadAppearance().imagePath, second.imagePath)
})

test('写设置或存图片失败不损失原背景，回滚新文件', async () => {
  const r = runtime()
  const first = await r.appearance.saveBackgroundImage('/temp/first.jpg')
  r.flags.writeFailure = true
  await assert.rejects(r.appearance.saveBackgroundImage('/temp/new.jpg'), /保存失败/)
  assert.equal(r.appearance.loadAppearance().imagePath, first.imagePath)
  assert.deepEqual([...r.files], [first.imagePath])
  r.flags.writeFailure = false
  r.flags.imageFailure = true
  await assert.rejects(r.appearance.saveBackgroundImage('/temp/new.jpg'), /图片保存失败/)
  assert.deepEqual([...r.files], [first.imagePath])
})

test('跟随主题保留图片，移除和恢复默认在写入成功后清理', async () => {
  const r = runtime()
  const image = await r.appearance.saveBackgroundImage('/temp/first.jpg')
  const preset = r.appearance.saveAppearance({ ...image, background: 'theme' })
  assert.equal(r.appearance.appearanceLayers(preset).imagePath, '')
  assert.ok(r.files.has(image.imagePath))
  r.appearance.saveAppearance({ ...preset, background: 'image' })
  r.flags.writeFailure = true
  assert.throws(() => r.appearance.removeBackgroundImage(), /保存失败/)
  assert.ok(r.files.has(image.imagePath))
  r.flags.writeFailure = false
  assert.equal(r.appearance.removeBackgroundImage().imagePath, '')
  assert.ok(!r.files.has(image.imagePath))
  await r.appearance.saveBackgroundImage('/temp/other.jpg')
  const reset = r.appearance.resetAppearance()
  assert.equal(reset.brightness, 50)
  assert.equal(reset.transparency, 0)
  assert.equal(reset.background, 'theme')
  assert.equal(r.files.size, 0)
})

test('图片文件丢失时回落预设，保留原存储供用户处理', async () => {
  const r = runtime()
  const image = await r.appearance.saveBackgroundImage('/temp/first.jpg')
  r.files.delete(image.imagePath)
  const writes = r.flags.writes
  const result = r.appearance.loadAppearance()
  assert.equal(result.background, 'theme')
  assert.equal(result.imagePath, '')
  assert.equal(r.storage.get(r.appearance.APPEARANCE_KEY).imagePath, image.imagePath)
  assert.equal(r.flags.writes, writes)
})

test('背景实时预览不写缓存，组件卸载后移除监听', () => {
  const r = runtime()
  const background = r.component('components/appearance-background/appearance-background.js')
  background.attach()
  r.appearance.publishAppearance({ ...r.appearance.DEFAULT_APPEARANCE, background: 'image', imagePath: 'wxfile://usr/planner-background-preview.png', brightness: 0, transparency: 25 })
  assert.equal(background.instance.data.opacity, 0.75)
  assert.equal(background.instance.data.shadeColor, '#000000')
  assert.ok(Math.abs(background.instance.data.shadeOpacity - 0.6) < 0.00001)
  assert.equal(r.flags.writes, 0)
  background.detach()
  r.appearance.publishAppearance({ ...r.appearance.DEFAULT_APPEARANCE, transparency: 100 })
  assert.equal(background.instance.data.opacity, 0.75)
})

test('滑块拖动实时预览，松手保存，保存失败恢复已存设置', () => {
  const r = runtime()
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  settings.instance.previewSlider(event('brightness', 20))
  assert.equal(settings.instance.data.settings.brightness, 20)
  assert.equal(r.flags.writes, 0)
  settings.instance.saveSlider(event('brightness', 20))
  assert.equal(r.appearance.loadAppearance().brightness, 20)
  r.flags.writeFailure = true
  settings.instance.previewSlider(event('brightness', 80))
  settings.instance.saveSlider(event('brightness', 80))
  assert.equal(settings.instance.data.settings.brightness, 20)
  assert.match(settings.instance.data.error, /保存失败/)
})

test('选择图片取消与超限不改缓存，成功后持久化并解除忙碌状态', async () => {
  const r = runtime()
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  settings.instance.chooseBackground()
  r.chooser.fail({ errMsg: 'chooseImage:fail cancel' })
  assert.equal(settings.instance.data.busy, false)
  assert.equal(settings.instance.data.error, '')
  assert.equal(r.flags.writes, 0)
  settings.instance.chooseBackground()
  r.chooser.success({ tempFiles: [{ path: '/tmp/large.jpg', size: 6 * 1024 * 1024 }] })
  assert.equal(r.flags.writes, 0)
  assert.match(settings.instance.data.error, /5 MB/)
  settings.instance.chooseBackground()
  r.chooser.success({ tempFiles: [{ path: '/tmp/valid.jpg', size: 4096 }] })
  await flush()
  assert.equal(settings.instance.data.busy, false)
  assert.equal(settings.instance.data.settings.background, 'image')
  assert.ok(r.files.has(settings.instance.data.settings.imagePath))
})

test('使用兼容的单图接口保留主题，调用异常不锁住设置', async () => {
  const r = runtime()
  r.wx.chooseImage = options => options.success({ tempFiles: [{ path: '/tmp/legacy.jpg', size: 4096 }] })
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest' })
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  settings.instance.chooseBackground()
  await flush()
  assert.equal(settings.instance.data.busy, false)
  assert.equal(settings.instance.data.settings.theme, 'forest')
  assert.equal(settings.instance.data.settings.background, 'image')
  const saved = JSON.stringify(r.appearance.loadAppearance())
  r.wx.chooseImage = () => { throw new Error('unsupported') }
  settings.instance.chooseBackground()
  assert.equal(settings.instance.data.busy, false)
  assert.match(settings.instance.data.error, /无法选择图片/)
  assert.equal(JSON.stringify(r.appearance.loadAppearance()), saved)
})

test('导航从当前页面同步选中态，通过 switchTab 切换，失败不误选', () => {
  const r = runtime()
  const bar = r.component('components/primary-navigation/primary-navigation.js')
  r.flags.route = 'pages/records/records'
  bar.attach()
  assert.equal(bar.instance.data.selected, 1)
  bar.instance.switchTab({ currentTarget: { dataset: { index: 2 } } })
  assert.equal(r.switches[0], '/pages/statistics/statistics')
  assert.equal(bar.instance.data.selected, 2)
  r.flags.tabFailure = true
  bar.instance.switchTab({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(bar.instance.data.selected, 2)
  bar.instance.switchTab({ currentTarget: { dataset: { index: 99 } } })
  assert.equal(r.switches.length, 2)
  r.navigation.syncPrimaryTab()
  assert.equal(r.tabState.selected, 2)
  assert.equal(r.navigation.tabIndexForRoute('pages/backup/backup'), -1)
})

test('小程序注册的主页面与导航一致，空状态使用切栏跳转', () => {
  const r = runtime()
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'))
  assert.equal(app.tabBar.custom, true)
  assert.deepEqual(app.tabBar.list.map(item => item.pagePath), Array.from(r.navigation.PRIMARY_TABS, item => item.pagePath))
  for (const tab of app.tabBar.list) assert.ok(app.pages.includes(tab.pagePath))
  for (const name of ['pages/daily/daily.wxml', 'pages/statistics/statistics.wxml']) {
    const source = fs.readFileSync(path.join(root, name), 'utf8')
    for (const tag of source.match(/<navigator[^>]*url="\/pages\/records\/records"[^>]*>/g) || []) {
      assert.match(tag, /open-type="switchTab"/)
    }
  }
})


test('恢复默认可修复损坏的外观缓存，不删除其他本机数据', () => {
  const r = runtime()
  r.storage.set(r.appearance.APPEARANCE_KEY, { background: 'image', imagePath: 'https://example.com/invalid.jpg' })
  r.storage.set('activity-events:v2:device-local', { sentinel: 'keep' })
  assert.throws(() => r.appearance.loadAppearance())
  assert.equal(r.appearance.resetAppearance().background, 'theme')
  assert.equal(r.appearance.loadAppearance().imagePath, '')
  assert.equal(r.storage.get('activity-events:v2:device-local').sentinel, 'keep')
  assert.equal(r.removed.length, 0)
})


test('设置为第四栏，通过外观小项进入独立主题背景页', () => {
  const r=runtime()
  assert.equal(r.navigation.tabIndexForRoute('pages/settings/settings'),3)
  const bar=r.component('components/primary-navigation/primary-navigation.js')
  r.flags.route='pages/settings/settings';bar.show()
  assert.equal(bar.instance.data.selected,3)
  const home=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
  const settings=fs.readFileSync(path.join(root,'pages/settings/settings.wxml'),'utf8')
  assert.ok(!home.includes('<appearance-settings'))
  assert.ok(!settings.includes('<appearance-settings'))
  assert.ok(settings.includes('url="/pages/appearance/appearance"'))
  const appearance=fs.readFileSync(path.join(root,'pages/appearance/appearance.wxml'),'utf8')
  assert.ok(appearance.includes('<appearance-settings'))
  assert.ok(appearance.includes('title="外观" back="{{true}}"'))
  assert.ok(!appearance.includes('<primary-navigation'))
  const config=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
  assert.ok(config.pages.includes('pages/appearance/appearance'))
  assert.equal(r.navigation.tabIndexForRoute('pages/appearance/appearance'),-1)
})


test('四个主页面均承载可点击的共享导航按钮，原生占位不覆盖页面', () => {
  const r=runtime()
  for(const tab of r.navigation.PRIMARY_TABS){
    const wxml=fs.readFileSync(path.join(root,tab.pagePath+'.wxml'),'utf8')
    const config=JSON.parse(fs.readFileSync(path.join(root,tab.pagePath+'.json'),'utf8'))
    assert.ok(wxml.includes('<primary-navigation id="primary-navigation"'))
    assert.ok(config.usingComponents['primary-navigation'])
  }
  const navigation=fs.readFileSync(path.join(root,'components/primary-navigation/primary-navigation.wxml'),'utf8')
  assert.match(navigation, /<button[^>]*bindtap="switchTab"/)
  const placeholder=fs.readFileSync(path.join(root,'custom-tab-bar/index.wxml'),'utf8')
  assert.ok(placeholder.includes('height: 0'))
})


test('预设主题同时提供卡片和按钮配色，自定义图片启用毛玻璃', () => {
  const r=runtime()
  const base=r.appearance.DEFAULT_APPEARANCE
  const themes=['default','sage','sand','mist'].map(theme=>r.appearance.appearanceTheme({...base,theme}))
  assert.equal(new Set(themes.map(theme=>theme.themeStyle)).size,4)
  for(const theme of themes){
    assert.ok(theme.themeStyle.includes('--theme-accent:'))
    assert.ok(theme.themeStyle.includes('--theme-surface:'))
    assert.ok(theme.themeStyle.includes('--theme-border:'))
    assert.equal(theme.glass,false)
    assert.ok(theme.themeStyle.includes('--theme-blur:none'))
  }
  const glass=r.appearance.appearanceTheme({...base,background:'image',imagePath:'wxfile://usr/planner-background-preview.png'})
  assert.equal(glass.glass,true)
  assert.ok(glass.themeStyle.includes('rgba(255,255,255,0.6)'))
  assert.ok(glass.themeStyle.includes('--theme-blur:blur(18px)'))
  assert.equal(glass.themeNavigation,'rgba(255,255,255,0.68)')
})

test('页面主题实时响应切换，重新绑定恢复保存值，卸载停止订阅', () => {
  const r=runtime()
  const page={data:{},setData(value){Object.assign(this.data,value)}}
  r.appearance.bindAppearanceTheme(page)
  const original=page.data.themeStyle
  r.appearance.saveAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:'sand'})
  assert.notEqual(page.data.themeStyle,original)
  assert.equal(page.data.themeNavigation,'#f2e7d8')
  r.appearance.unbindAppearanceTheme(page)
  const previous=page.data.themeStyle
  r.appearance.saveAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:'mist'})
  assert.equal(page.data.themeStyle,previous)
  r.appearance.bindAppearanceTheme(page)
  assert.equal(page.data.themeNavigation,'#e2e8ef')
  r.appearance.unbindAppearanceTheme(page)
})


test('主题注册表为每个预设提供完整语义键，所有页面可动态加载', () => {
  const r=runtime()
  const themes=r.themes.THEME_PRESETS
  const required=['accent','text','muted','surface','soft','border','avatar','avatar-line','danger','warning','reference','group']
  for(const preset of themes){
    const theme=r.appearance.appearanceTheme({...r.appearance.DEFAULT_APPEARANCE,theme:preset.id})
    for(const key of required)assert.ok(theme.themeStyle.includes('--theme-'+key+':'),preset.id+' missing '+key)
    assert.ok(theme.themeStyle.includes('--theme-text:'+theme.themeText))
    assert.ok(theme.themeStyle.includes('--theme-muted:'+theme.themeMuted))
  }
  const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
  for(const page of app.pages){
    const template=fs.readFileSync(path.join(root,page+'.wxml'),'utf8')
    assert.match(template,/^<view class="theme-root /,page+' must resolve theme on root')
    assert.ok(template.includes('style="{{themeStyle}}"'))
    const source=fs.readFileSync(path.join(root,page+'.ts'),'utf8')
    assert.ok(source.includes('bindAppearanceTheme(this)'),page+' must restore dynamic theme')
  }
})


test('主题变化刷新原生控件实例键，保持开启状态，滑块预览不反复重建', () => {
  const r=runtime()
  const page={data:{comparisonEnabled:true,groupComparisonEnabled:false},setData(value){Object.assign(this.data,value)}}
  r.appearance.bindAppearanceTheme(page)
  const firstKey=page.data.themeControls[0].id
  r.appearance.saveAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:'midnight'})
  assert.notEqual(page.data.themeControls[0].id,firstKey)
  assert.equal(page.data.themeControls[0].accent,page.data.themeAccent)
  assert.equal(page.data.comparisonEnabled,true)
  assert.equal(page.data.groupComparisonEnabled,false)
  const darkKey=page.data.themeControls[0].id
  r.appearance.publishAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:'midnight',brightness:30,transparency:20})
  assert.equal(page.data.themeControls[0].id,darkKey)
  r.appearance.unbindAppearanceTheme(page)
})

test('纯白为中性色，三个暗色主题可保存并提供可读的正文与按钮对比度', () => {
  const r=runtime()
  function variables(theme){return Object.fromEntries(theme.themeStyle.split(';').map(pair=>{const i=pair.indexOf(':');return[pair.slice(0,i),pair.slice(i+1)]}))}
  function luminance(hex){const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4);return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722}
  function contrast(a,b){const x=luminance(a),y=luminance(b);return(Math.max(x,y)+0.05)/(Math.min(x,y)+0.05)}
  const white=variables(r.appearance.appearanceTheme(r.appearance.DEFAULT_APPEARANCE))
  assert.equal(white['--theme-surface'],'#ffffff')
  const rgb=[1,3,5].map(i=>parseInt(white['--theme-accent'].slice(i,i+2),16))
  assert.ok(Math.max(...rgb)-Math.min(...rgb)<20)
  for(const background of ['charcoal','midnight','forest']){
    r.appearance.saveAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:background})
    assert.equal(r.appearance.loadAppearance().theme,background)
    const theme=r.appearance.appearanceTheme(r.appearance.loadAppearance())
    assert.equal(theme.themeDark,true)
    const colors=variables(theme)
    assert.ok(contrast(colors['--theme-text'],colors['--theme-surface'])>=4.5,background+' text')
    assert.ok(contrast(colors['--theme-muted'],colors['--theme-surface'])>=4.5,background+' muted text')
    assert.ok(contrast(colors['--theme-on-accent'],colors['--theme-accent'])>=4.5,background+' button')
  }
})


test('主题和背景独立保存：换主题保留图片，换背景保留主题', async () => {
  const r=runtime()
  const editor=r.component('components/appearance-settings/appearance-settings.js')
  editor.attach()
  editor.instance.selectTheme({currentTarget:{dataset:{id:'midnight'}}})
  assert.equal(r.appearance.loadAppearance().theme,'midnight')
  assert.equal(r.appearance.loadAppearance().background,'theme')
  editor.instance.followTheme()
  assert.equal(r.appearance.loadAppearance().theme,'midnight')
  assert.equal(r.appearance.loadAppearance().background,'theme')
  const image=await r.appearance.saveBackgroundImage('/temp/wallpaper.png')
  editor.instance.reloadSettings()
  assert.equal(image.theme,'midnight')
  assert.equal(image.background,'image')
  editor.instance.selectTheme({currentTarget:{dataset:{id:'sage'}}})
  const selected=r.appearance.loadAppearance()
  assert.equal(selected.theme,'sage')
  assert.equal(selected.background,'image')
  assert.equal(selected.imagePath,image.imagePath)
  assert.ok(r.files.has(image.imagePath))
  const state=r.appearance.appearanceTheme(selected)
  assert.equal(state.glass,true)
  assert.equal(state.themeAccent,'#42653c')
})

test('背景重置与移除只清理背景文件，保留主题和其他记录', async () => {
  const r=runtime()
  r.appearance.saveAppearance({...r.appearance.DEFAULT_APPEARANCE,theme:'forest'})
  const image=await r.appearance.saveBackgroundImage('/temp/photo.png')
  const reset=r.appearance.resetBackground()
  assert.equal(reset.theme,'forest')
  assert.equal(reset.background,'theme')
  assert.ok(!r.files.has(image.imagePath))
  const next=await r.appearance.saveBackgroundImage('/temp/photo2.png')
  const removed=r.appearance.removeBackgroundImage()
  assert.equal(removed.theme,'forest')
  assert.ok(!r.files.has(next.imagePath))
})

test('独立主题保留旧组合选择，浅深分类完整且无重复', () => {
  const r=runtime()
  const old={background:'mist',imagePath:'',brightness:25,transparency:30}
  r.storage.set(r.appearance.APPEARANCE_KEY,old)
  const converted=r.appearance.loadAppearance()
  assert.equal(converted.theme,'mist')
  assert.equal(converted.background,'theme')
  assert.equal(converted.brightness,25)
  assert.equal(converted.blur,0)
  assert.equal(converted.uiTransparency,0)
  assert.equal(converted.uiBlur,18)
  assert.equal(r.storage.get(r.appearance.APPEARANCE_KEY).theme,undefined)
  const groups=r.themes.THEME_GROUPS
  assert.deepEqual(Array.from(groups,g=>g.id),['light','dark'])
  const ids=groups.flatMap(g=>Array.from(g.items,item=>item.id))
  assert.equal(new Set(ids).size,r.themes.THEME_IDS.length)
  for(const group of groups)for(const item of group.items)assert.equal(item.dark,group.id==='dark')
  const darkGlass=r.appearance.appearanceTheme({...converted,theme:'midnight',background:'image',imagePath:'wxfile://usr/planner-background-test.png'})
  assert.equal(darkGlass.themeDark,true)
  assert.ok(darkGlass.themeStyle.includes('rgba(27,42,61,0.76)'))
  assert.equal(darkGlass.themeAccent,'#a4c9f1')
})


test('默认背景跟随主题，旧颜色预设退出且自定义显示参数不影响默认背景', async () => {
  const r=runtime()
  const base=r.appearance.DEFAULT_APPEARANCE
  for(const theme of r.themes.THEME_IDS){
    const settings={...base,theme,background:'theme',brightness:0,transparency:100}
    const layer=r.appearance.appearanceLayers(settings)
    assert.equal(layer.color,r.themes.THEME_REGISTRY[theme].colors.navigation)
    assert.equal(layer.opacity,1)
    assert.equal(layer.shadeOpacity,0)
  }
  assert.throws(()=>r.appearance.saveAppearance({...base,background:'sand'}))
  r.appearance.saveAppearance({...base,theme:'midnight'})
  const image=await r.appearance.saveBackgroundImage('/temp/wallpaper.png')
  const editor=r.component('components/appearance-settings/appearance-settings.js')
  editor.attach();editor.instance.followTheme()
  assert.equal(r.appearance.loadAppearance().theme,'midnight')
  assert.equal(r.appearance.loadAppearance().background,'theme')
  assert.equal(r.appearance.loadAppearance().imagePath,image.imagePath)
  editor.instance.selectSavedImage()
  assert.equal(r.appearance.loadAppearance().background,'image')
  assert.equal(r.appearance.loadAppearance().theme,'midnight')
})


test('图片毛玻璃保留每种主题的面板和按钮色相', () => {
  const r=runtime()
  function rgba(hex,alpha){return 'rgba('+[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).join(',')+','+alpha+')'}
  for(const id of r.themes.THEME_IDS){
    const palette=r.themes.THEME_REGISTRY[id]
    const theme=r.appearance.appearanceTheme({...r.appearance.DEFAULT_APPEARANCE,theme:id,background:'image',imagePath:'wxfile://usr/planner-background-preview.png'})
    assert.ok(theme.themeStyle.includes('--theme-surface:'+rgba(palette.colors.surface,palette.dark?0.76:0.60)))
    assert.ok(theme.themeStyle.includes('--theme-soft:'+rgba(palette.colors.soft,palette.dark?0.66:0.42)))
    assert.equal(theme.themeAccent,palette.colors.accent)
  }
})

// A blurred background must remain separate from the selected UI theme and glass panels.
test('图片模糊度实时预览、持久化与重置，跟随主题时不生效', () => {
  const r = runtime()
  const local = { ...r.appearance.DEFAULT_APPEARANCE, theme: 'forest', background: 'image', imagePath: 'wxfile://usr/planner-background-blur.png' }
  r.files.add(local.imagePath)
  r.appearance.saveAppearance(local)
  const background = r.component('components/appearance-background/appearance-background.js')
  background.attach()
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  const writes = r.flags.writes
  settings.instance.previewSlider(event('blur', 12))
  assert.equal(background.instance.data.blur, 12)
  assert.equal(r.flags.writes, writes)
  assert.equal(r.appearance.loadAppearance().blur, 0)
  settings.instance.saveSlider(event('blur', 12))
  assert.equal(r.appearance.loadAppearance().blur, 12)
  settings.instance.selectTheme({ currentTarget: { dataset: { id: 'midnight' } } })
  assert.equal(background.instance.data.blur, 12)
  assert.equal(r.appearance.loadAppearance().theme, 'midnight')
  settings.instance.followTheme()
  assert.equal(background.instance.data.blur, 0)
  assert.equal(r.appearance.loadAppearance().blur, 12)
  settings.instance.resetBackground()
  assert.equal(r.appearance.loadAppearance().blur, 0)
  assert.equal(r.appearance.loadAppearance().theme, 'midnight')
})

test('兼容外观接口仅手动请求，序列化不含本机路径且恢复无图跟随主题', async () => {
  const r=runtime(true)
  const local={...r.appearance.DEFAULT_APPEARANCE,theme:'forest',background:'image',imagePath:'wxfile://usr/planner-background-test.png',blur:14}
  r.files.add(local.imagePath)
  r.appearance.saveAppearance(local)
  assert.equal(r.requests.length,0)
  const pending=r.cloud.saveCloudAppearance(local)
  await flush()
  const put=r.requests.at(-1)
  assert.equal(put.method,'PUT')
  assert.equal(put.data.imagePath,undefined)
  assert.equal(put.data.blur,14)
  put.success({statusCode:200,data:{settings:put.data}})
  const cloud=await pending
  assert.equal(cloud.theme,'forest')
  assert.equal(r.cloud.appearanceFromCloud(cloud,{...local,imagePath:''}).background,'theme')
  const before=JSON.stringify(r.appearance.loadAppearance())
  const denied=r.cloud.fetchCloudAppearance()
  await flush()
  r.requests.at(-1).success({statusCode:401,data:{}})
  await assert.rejects(denied,/登录/)
  assert.equal(JSON.stringify(r.appearance.loadAppearance()),before)
  assert.deepEqual(r.invalidated,['test-session'])
})

test('界面透明度统一更新背景语义色，保持文字图表与图片参数独立', () => {
  const r = runtime()
  const local = { ...r.appearance.DEFAULT_APPEARANCE, theme: 'midnight', background: 'image', imagePath: 'wxfile://usr/planner-background-ui.png', blur: 7, transparency: 23 }
  r.files.add(local.imagePath)
  r.appearance.saveAppearance(local)
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  const writes = r.flags.writes
  const normal = r.appearance.appearanceTheme(local)
  settings.instance.previewSlider(event('uiTransparency', 50))
  assert.equal(r.flags.writes, writes)
  const preview = r.appearance.appearanceTheme(settings.instance.data.settings)
  const variables = style => Object.fromEntries(style.split(';').map(item => item.split(':')))
  const before = variables(normal.themeStyle), after = variables(preview.themeStyle)
  assert.equal(after['--theme-glass-surface'], 'rgba(27,42,61,0.41)')
  assert.equal(after['--theme-glass-soft'], 'rgba(43,62,86,0.36)')
  for (const role of ['text', 'muted', 'accent', 'reference', 'group', 'surface', 'soft', 'border', 'avatar']) assert.equal(after['--theme-'+role], before['--theme-'+role])
  assert.equal(r.appearance.appearanceTheme({ ...local, background: 'theme', uiTransparency: 70 }).themeStyle,
    r.appearance.appearanceTheme({ ...local, background: 'theme', uiTransparency: 0 }).themeStyle)
  assert.equal(preview.themeControls[0].id, normal.themeControls[0].id)
  settings.instance.saveSlider(event('uiTransparency', 50))
  const stored = r.appearance.loadAppearance()
  assert.equal(stored.uiTransparency, 50)
  assert.equal(stored.blur, 7)
  assert.equal(stored.transparency, 23)
  assert.equal(stored.imagePath, local.imagePath)
  settings.instance.resetBackground()
  assert.equal(r.appearance.loadAppearance().uiTransparency, 50)
  settings.instance.resetSettings()
  assert.equal(r.appearance.loadAppearance().uiTransparency, 0)
})

test('云端界面透明度兼容旧预设并随保存恢复，拒绝非法数值', () => {
  const r = runtime()
  const local = { ...r.appearance.DEFAULT_APPEARANCE, uiTransparency: 45 }
  const cloud = r.cloud.appearanceToCloud(local)
  assert.equal(cloud.uiTransparency, 45)
  assert.equal(r.cloud.appearanceFromCloud(cloud, r.appearance.DEFAULT_APPEARANCE).uiTransparency, 45)
  const { uiTransparency, ...old } = cloud
  assert.equal(r.cloud.appearanceFromCloud(old, local).uiTransparency, 0)
  for (const value of [-1, 101, 0.5, null]) assert.throws(() => r.cloud.appearanceFromCloud({ ...cloud, uiTransparency: value }, local))
})

test('毛玻璃模糊度独立实时预览与保存，背景模糊和非玻璃样式不变', () => {
  const r = runtime()
  const local = { ...r.appearance.DEFAULT_APPEARANCE, theme: 'mist', background: 'image', imagePath: 'wxfile://usr/planner-background-glass.png', blur: 9, uiTransparency: 40 }
  r.files.add(local.imagePath)
  r.appearance.saveAppearance(local)
  const settings = r.component('components/appearance-settings/appearance-settings.js')
  settings.attach()
  const before = r.appearance.appearanceTheme(local)
  const writes = r.flags.writes
  settings.instance.previewSlider(event('uiBlur', 4))
  const preview = r.appearance.appearanceTheme(settings.instance.data.settings)
  assert.match(preview.themeStyle, /--theme-blur:blur\(4px\)/)
  assert.equal(preview.themeControls[0].id, before.themeControls[0].id)
  assert.equal(r.flags.writes, writes)
  assert.equal(r.appearance.loadAppearance().uiBlur, 18)
  settings.instance.saveSlider(event('uiBlur', 4))
  const saved = r.appearance.loadAppearance()
  assert.equal(saved.uiBlur, 4)
  assert.equal(saved.blur, 9)
  assert.equal(saved.uiTransparency, 40)
  assert.equal(r.appearance.appearanceLayers(saved).blur, 9)
  assert.match(r.appearance.appearanceTheme({ ...saved, uiBlur: 0 }).themeStyle, /--theme-blur:none/)
  assert.match(r.appearance.appearanceTheme({ ...saved, background: 'theme', uiBlur: 30 }).themeStyle, /--theme-blur:none/)
  settings.instance.resetBackground()
  assert.equal(r.appearance.loadAppearance().uiBlur, 4)
  settings.instance.resetSettings()
  assert.equal(r.appearance.loadAppearance().uiBlur, 18)
  const cloud = r.cloud.appearanceToCloud(saved)
  assert.equal(cloud.uiBlur, 4)
  const { uiBlur, ...legacy } = cloud
  assert.equal(r.cloud.appearanceFromCloud(legacy, saved).uiBlur, 18)
  for (const value of [-1, 31, 1.5, null]) assert.throws(() => r.cloud.appearanceFromCloud({ ...cloud, uiBlur: value }, saved))
})

test('只有外观持久化成功通知云存队列，实时预览和失败不通知', () => {
  const r = runtime()
  const changes = []
  const stop = r.changes.subscribeLocalChanges(change => changes.push(change.category))
  r.appearance.publishAppearance({ ...r.appearance.DEFAULT_APPEARANCE, brightness: 25 })
  assert.deepEqual(changes, [])
  r.appearance.saveAppearance({ ...r.appearance.DEFAULT_APPEARANCE, theme: 'sand' })
  assert.deepEqual(changes, ['appearance'])
  r.flags.writeFailure = true
  assert.throws(() => r.appearance.saveAppearance(r.appearance.DEFAULT_APPEARANCE))
  assert.deepEqual(changes, ['appearance'])
  stop()
})
