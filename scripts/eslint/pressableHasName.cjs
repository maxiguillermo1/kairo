/**
 * @fileoverview Every pressable gets a name VoiceOver can read and a role (docs/ACCESSIBILITY.md).
 *
 * Kairo's screens are compiled JSX, `_jsx(Touchable, props)`, which JSX accessibility linters can't
 * read. A pressable is named by `accessibilityLabel` or by text inside it. One whose children are only
 * other elements, an icon say, needs the label. A pressable hidden from VoiceOver, such as a sheet's
 * backdrop, needs neither. Props spread from elsewhere, or children the rule can't see, pass.
 */

const PRESSABLES = new Set(['Pressable', 'Touchable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback']);

const isElement = (node) => node?.type === 'CallExpression' && node.callee.type === 'Identifier' && /^_jsxs?$/.test(node.callee.name);
const keyOf = (property) => property.key?.name ?? property.key?.value;

const childrenOf = (element) => element.arguments[1]?.type === 'ObjectExpression'
    ? element.arguments[1].properties.find((property) => keyOf(property) === 'children')?.value
    : undefined;

/** Merges what parts of the children show: text wins, then anything the rule can't see. */
const merge = (kinds) => (kinds.includes('text') ? 'text' : kinds.includes('unknown') ? 'unknown' : 'elements');

/**
 * What the children show VoiceOver: 'text' (a string or a `Text` element somewhere in them),
 * 'elements' (only elements, an icon say, with no text), or 'unknown' (a variable or an expression).
 * Only children count. A string in another prop, an icon's name say, is not text.
 */
function classify(node) {
    if (!node || (node.type === 'Literal' && typeof node.value !== 'string'))
        return 'elements';
    if (node.type === 'Literal')
        return node.value.trim() === '' ? 'elements' : 'text';
    if (node.type === 'TemplateLiteral')
        return 'text';
    if (isElement(node))
        return node.arguments[0]?.type === 'Identifier' && node.arguments[0].name === 'Text' ? 'text' : classify(childrenOf(node));
    if (node.type === 'ArrayExpression')
        return merge(node.elements.map(classify));
    if (node.type === 'ConditionalExpression')
        return merge([classify(node.consequent), classify(node.alternate)]);
    if (node.type === 'LogicalExpression')
        return merge([classify(node.left), classify(node.right)]);
    return 'unknown';
}

/** 'none' when there are no children, otherwise what they show. */
const childrenKind = (children) => (children ? classify(children) : 'none');

const hiddenFromVoiceOver = (props) => props.some((property) => {
    const value = property.value;
    switch (keyOf(property)) {
        case 'accessible': return value?.type === 'Literal' && value.value === false;
        case 'accessibilityElementsHidden': return value?.type === 'Literal' && value.value === true;
        case 'importantForAccessibility': return value?.type === 'Literal' && value.value === 'no-hide-descendants';
        default: return false;
    }
});

module.exports = {
    meta: {
        type: 'problem',
        docs: { description: 'Every pressable has a name VoiceOver can read and a role (docs/ACCESSIBILITY.md).' },
        schema: [],
        messages: {
            name: '{{component}} shows no text, so give it an accessibilityLabel VoiceOver can read (docs/ACCESSIBILITY.md).',
            role: '{{component}} needs an accessibilityRole, usually "button", so VoiceOver says what it does (docs/ACCESSIBILITY.md).',
        },
    },
    create(context) {
        return {
            CallExpression(node) {
                const [component, props] = node.arguments;
                if (!isElement(node) || component?.type !== 'Identifier' || !PRESSABLES.has(component.name) || props?.type !== 'ObjectExpression')
                    return;
                if (props.properties.some((property) => property.type === 'SpreadElement') || hiddenFromVoiceOver(props.properties))
                    return;
                const keys = new Set(props.properties.map(keyOf));
                const children = props.properties.find((property) => keyOf(property) === 'children')?.value;
                if (!keys.has('accessibilityLabel') && !keys.has('aria-label') && ['none', 'elements'].includes(childrenKind(children)))
                    context.report({ node, messageId: 'name', data: { component: component.name } });
                if (!keys.has('accessibilityRole') && !keys.has('role'))
                    context.report({ node, messageId: 'role', data: { component: component.name } });
            },
        };
    },
};
