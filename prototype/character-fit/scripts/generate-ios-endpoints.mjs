import fs from 'node:fs';
import '../ai-protocol.js';
const P = globalThis.POSA_AI_PROTOCOL;
const providers = P.providers;
const names = Object.keys(providers);
const swift = [];
swift.push('// 自动生成 —— 数据源是 prototype/character-fit/ai-protocol.js（唯一真源）。');
swift.push('// 生成器：prototype/character-fit/scripts/generate-ios-endpoints.mjs');
swift.push('// 改端点请改 ai-protocol.js，然后重跑生成器，别手改本文件。');
swift.push('import Foundation');
swift.push('');
swift.push('enum AIEndpoint {');
swift.push('    static let providers: [String: (chat: String, models: String)] = [');
for (const name of names) {
  const p = providers[name];
  swift.push('        "' + name + '": ("' + p.chatUrl + '", "' + p.modelsUrl + '"),');
}
swift.push('    ]');
swift.push('    static let defaultProvider = "' + (P.defaultProvider || 'deepseek') + '"');
swift.push('}');
swift.push('');
const out = swift.join('\n');
fs.writeFileSync(new URL('../ios/Posa/AIEndpoint.swift', import.meta.url), out, 'utf8');
console.log('providers=' + names.length + ' -> ' + names.join(', '));
console.log('defaultProvider=' + (P.defaultProvider || 'deepseek'));
console.log('sample chatUrl=' + providers[names[0]].chatUrl);
console.log('AIEndpoint.swift bytes=' + out.length);
