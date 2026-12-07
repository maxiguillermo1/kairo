/**
 * @fileoverview The pressable-name rule: icon-only pressables need a label, every pressable a role,
 * and controls hidden from VoiceOver need neither.
 */
const { RuleTester } = require('eslint');
const rule = require('./pressableHasName.cjs');

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const element = (props) => `import { jsx as _jsx } from 'react/jsx-runtime';\n_jsx(Touchable, ${props});`;

// RuleTester makes its own describe and it blocks from Jest's globals.
tester.run('kairo/pressable-has-name', rule, {
            valid: [
                // Named by its label.
                element("{ onPress, accessibilityRole: 'button', accessibilityLabel: 'Back', children: _jsx(Ionicons, { name: 'chevron-back' }) }"),
                // Named by the text inside it.
                element("{ onPress, accessibilityRole: 'button', children: _jsx(Text, { children: 'Save' }) }"),
                element("{ onPress, accessibilityRole: 'button', children: [_jsx(Ionicons, {}), _jsxs(View, { children: [_jsx(Text, { children: title })] })] }"),
                // A sheet's backdrop, hidden from VoiceOver.
                element("{ onPress, accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants', children: _jsx(View, {}) }"),
                // Props or children the rule can't see.
                element("{ ...rest, onPress }"),
                element("{ onPress, accessibilityRole: 'button', children: label }"),
                // Not a pressable.
                "import { jsx as _jsx } from 'react/jsx-runtime';\n_jsx(View, { children: _jsx(Ionicons, {}) });",
            ],
            invalid: [
                {
                    code: element("{ onPress, accessibilityRole: 'button', children: _jsx(Ionicons, { name: 'close' }) }"),
                    errors: [{ messageId: 'name' }],
                },
                {
                    code: element("{ onPress, accessibilityRole: 'button' }"),
                    errors: [{ messageId: 'name' }],
                },
                {
                    code: element("{ onPress, accessibilityLabel: 'Back', children: _jsx(Ionicons, { name: 'chevron-back' }) }"),
                    errors: [{ messageId: 'role' }],
                },
                {
                    code: element("{ onPress, children: [_jsx(Ionicons, {}), _jsx(View, {})] }"),
                    errors: [{ messageId: 'name' }, { messageId: 'role' }],
                },
                {
                    // Hidden only half way still counts as visible.
                    code: element("{ onPress, accessible: true, children: _jsx(Ionicons, {}) }"),
                    errors: [{ messageId: 'name' }, { messageId: 'role' }],
                },
            ],
});
