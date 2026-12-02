// Edit individual JSON5 properties without resolving or flattening OpenClaw $include files.
// OpenClaw itself validates the resulting candidate (including all relative references).
const lexeme = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}\[\]:,]|[^\s{}\[\]:,'"/]+/gy;
const invalid = () => new Error('OpenClaw 配置结构无法读取，请运行 openclaw config validate');

function keyName(raw) {
  if (raw[0] === '"' || raw[0] === "'") raw = raw.slice(1,-1);
  const escape = {b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v','0':'\0'};
  return raw.replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2})|(\r\n|[\s\S]))/gi,
    (_,unicode,hex,escaped) => unicode || hex ? String.fromCharCode(parseInt(unicode || hex,16)) :
      /^[\n\r\u2028\u2029]/.test(escaped) ? '' : escape[escaped] ?? escaped);
}

function tree(text) {
  const tokens = [];
  const pattern = new RegExp(lexeme);
  while (pattern.lastIndex < text.length) {
    const start = pattern.lastIndex;
    const item = pattern.exec(text)?.[0];
    if (!item) throw invalid();
    if (!/^\s|^\//.test(item)) tokens.push({raw:item,start,end:pattern.lastIndex});
  }
  let position = 0;
  function read() {
    const token = tokens[position++];
    if (!token) throw invalid();
    const array = token.raw === '[';
    if (!array && token.raw !== '{') return token;
    const close = array ? ']' : '}';
    const properties = new Map();
    const elements = [];
    let count = 0, trailing = false;
    while (tokens[position]?.raw !== close) {
      const key = array ? null : keyName(tokens[position++]?.raw ?? '');
      if (!array && tokens[position++]?.raw !== ':') throw invalid();
      const value = read();
      if (!array) {
        if (properties.has(key)) throw new Error('配置对象存在重复键，请先合并重复项');
        properties.set(key,value);
      }
      count++;
      trailing = tokens[position]?.raw === ',';
      if (array) elements.push({value, comma:trailing ? tokens[position] : null});
      if (!trailing) break;
      position++;
    }
    const end = tokens[position++];
    if (end?.raw !== close) throw invalid();
    return {...token, end:end.end, insert:end.start, properties, elements, count, trailing};
  }
  const root = read();
  if (root.raw !== '{' || position !== tokens.length) throw invalid();
  return root;
}

// Only the inline occurrences we saw in the effective configuration may be
// replaced. An inherited path requires changing the file that declares it.
export function pinPluginLoadPaths(raw, ownedPaths, target) {
  const paths = tree(raw).properties.get('plugins')?.properties?.get('load')?.properties?.get('paths');
  const remaining = new Map();
  for (const path of ownedPaths) remaining.set(path, (remaining.get(path) ?? 0) + 1);
  const edits = [];
  let pinned = false;
  const items = (paths?.elements ?? []).map(({value, comma}) => {
    const path = /^['"]/.test(value.raw) ? keyName(value.raw) : null;
    if (!remaining.has(path)) return {keep:true, comma};
    remaining.set(path, remaining.get(path) - 1);
    const keep = !pinned;
    pinned = true;
    if (!keep || path !== target) edits.push([value.start, value.end, keep ? JSON.stringify(target) : '']);
    return {keep, comma};
  });
  if ([...remaining.values()].some(count => count !== 0)) {
    throw new Error('当前主配置无法单独替换 nas-app-relay 加载路径，请在声明旧路径的 $include 文件中更新登记');
  }
  let hasFollowing = false;
  for (const {keep, comma} of items.reverse()) {
    if (comma && (!keep || (!hasFollowing && !paths.trailing))) edits.push([comma.start,comma.end,'']);
    hasFollowing ||= keep;
  }
  for (const [start,end,text] of edits.sort((a,b) => b[0] - a[0])) raw = raw.slice(0,start) + text + raw.slice(end);
  return raw;
}

export function patchDocument(raw, patch) {
  const root = tree(raw);
  const edits = [];
  function change(node, delta) {
    if (delta && typeof delta === 'object') {
      const array = Array.isArray(delta);
      if (node.raw !== (array ? '[' : '{')) throw new Error('插件设置的本地值类型与所需修改不兼容，请检查继承配置');
      const additions = [];
      if (array) additions.push(...delta.map(value => JSON.stringify(value)));
      else for (const [name,value] of Object.entries(delta)) {
        if (node.properties.has(name)) change(node.properties.get(name),value);
        else additions.push(JSON.stringify(name) + ': ' + JSON.stringify(value));
      }
      if (additions.length) {
        const separator = node.count && !node.trailing ? ',' : '';
        edits.push([node.insert,node.insert, separator + '\n' + additions.join(',\n') + '\n']);
      }
    } else edits.push([node.start,node.end,JSON.stringify(delta)]);
  }
  change(root,patch);
  for (const [start,end,text] of edits.sort((a,b) => b[0] - a[0])) raw = raw.slice(0,start) + text + raw.slice(end);
  return raw;
}
