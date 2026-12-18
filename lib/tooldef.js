/**
 * Minimal local equivalent of `defineTool` from `@deepseek-ai/dsh-tools`.
 *
 * A linked local bundle cannot import packages that ship with the DSH
 * installation, so this module builds the same registry-ready shape using
 * plain JSON Schema. `ctx.tools.register()` only validates `output.schema`
 * and stores the definition, so no conversion layer is needed.
 */

const FALLBACK_RENDER = (_args, value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}];

/**
 * @param {{name:string, description:string, parameters?:object, output?:{schema:object, render?:Function}, execute:Function, presentCall?:Function, timeoutMs?:number}} options
 * @returns {object} a definition accepted by `ctx.tools.register`.
 */
export function defineTool(options) {
  const parameters = options.parameters ?? { type: 'object', properties: {}, additionalProperties: false };
  const output = options.output ?? {};
  const definition = {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: output.schema ?? { type: 'object' },
      render: output.render ?? FALLBACK_RENDER,
    },
    execute: options.execute,
  };
  if (options.presentCall) definition.presentCall = options.presentCall;
  if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) definition.timeoutMs = options.timeoutMs;
  return definition;
}
