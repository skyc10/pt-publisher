import { defineTool } from '@deepseek-ai/dsh-tools';
import { createTools } from './tools.js';

export const name = 'pt-publisher';
export const inject = ['tools'];

/**
 * DSH 插件壳：只注册工具，站点/流程逻辑都在 src/core、src/drivers、src/app。
 * 配置默认从 ~/.config/pt-publisher/config.json 读取；也可在插件行 config.configPath 覆盖。
 */
export function apply(ctx, config = {}) {
  ctx.effect(() => {
    const disposers = createTools({ defineTool, pluginConfig: config }).map((tool) => ctx.tools.register(tool));
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, 'pt-publisher: tools');
}
