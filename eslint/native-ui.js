const MESSAGE = 'Use Othrys components instead of native UI.'
const PICKER_TYPES = /^(date|datetime-local|month|week|time|color)$/i
const NATIVE_MODULE = /^(?:electron|@capacitor\/(?:dialog|toast|action-sheet))(?:\/|$)/

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { native: MESSAGE },
  },
  create(context) {
    return {
      JSXOpeningElement({
        name,
        attributes,
        loc,
      }) {
        const type = attributes.findLast(attribute => attribute.type === 'JSXAttribute'
          && attribute.name.name === 'type')
        const value = type?.value?.type === 'JSXExpressionContainer'
          ? type.value.expression : type?.value
        const input = [
          'input',
          'Input',
          'NativeInput',
        ].includes(name.name)
        const pickerType = value?.type === 'TemplateLiteral' && value.expressions.length === 0
          ? value.quasis[0].value.cooked : value?.value
        const nativePicker = input && typeof pickerType === 'string' && PICKER_TYPES.test(pickerType)

        const nativeElement = typeof name.name === 'string' && (/^[a-z]/.test(name.name)
          || [
            'NativeInput',
            'Input',
            'Textarea',
          ].includes(name.name))
        const nativeTitle = nativeElement
          && attributes.some(attribute => attribute.type === 'JSXAttribute' && attribute.name.name === 'title')

        const validation = attributes.findLast(attribute => attribute.type === 'JSXSpreadAttribute'
          || attribute.name.name === 'noValidate')
        const withoutValidation = validation?.type === 'JSXAttribute' && (validation.value === null
          || (validation.value.type === 'JSXExpressionContainer' && validation.value.expression.value === true))
        const nativeValidation = name.name === 'form' && !withoutValidation

        if (name.name === 'select' || nativePicker || nativeTitle || nativeValidation) {
          context.report({
            loc,
            messageId: 'native',
          })
        }
      },
      'ImportDeclaration, ImportExpression, ExportNamedDeclaration, ExportAllDeclaration, TSExternalModuleReference'({
        source,
        expression,
        loc,
      }) {
        const moduleSource = source ?? expression
        const specifier = moduleSource?.type === 'TemplateLiteral' && moduleSource.expressions.length === 0
          ? moduleSource.quasis[0].value.cooked : moduleSource?.value

        if (typeof specifier === 'string' && NATIVE_MODULE.test(specifier)) {
          context.report({
            loc,
            messageId: 'native',
          })
        }
      },
    }
  },
}
