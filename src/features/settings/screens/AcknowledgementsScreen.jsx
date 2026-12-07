import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * @fileoverview Settings → Acknowledgements: the notice of every open source package the app ships,
 * as their licenses ask. The list is generated from the bundles (`npm run notices`) and CI checks it
 * stays current (audit row 70).
 * @module features/settings/screens/AcknowledgementsScreen
 */
import React, { useCallback, useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ScreenHeader } from '@/components';
import { spacing, typography, useAppTheme } from '@/theme';
import { Touchable } from '@/ui/Touchable';
import notices from '../../../../assets/legal/third-party-notices.json';
const keyOf = (notice) => notice.name;
export default function AcknowledgementsScreen() {
    const navigation = useNavigation();
    const { system: s, groupedCanvas } = useAppTheme();
    const back = useMemo(() => (_jsx(Touchable, { onPress: () => navigation.goBack(), accessibilityRole: "button", accessibilityLabel: "Back", children: _jsx(Ionicons, { name: "chevron-back", size: 28, color: s.blue }) })), [navigation, s.blue]);
    const styles = useMemo(() => StyleSheet.create({
        container: { flex: 1, backgroundColor: groupedCanvas },
        list: { paddingHorizontal: spacing[4], paddingBottom: 120 },
        intro: { ...typography.footnote, color: s.secondaryLabel, paddingVertical: spacing[3] },
        item: { paddingVertical: spacing[4], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: s.separator },
        name: { ...typography.headline, color: s.label },
        license: { ...typography.footnote, color: s.secondaryLabel, marginTop: spacing[1] },
        text: { ...typography.caption1, color: s.secondaryLabel, marginTop: spacing[2] },
    }), [groupedCanvas, s.label, s.secondaryLabel, s.separator]);
    const renderItem = useCallback(({ item }) => (_jsxs(View, { style: styles.item, children: [_jsx(Text, { style: styles.name, accessibilityRole: "header", children: item.name }), _jsx(Text, { style: styles.license, children: item.license }), _jsx(Text, { style: styles.text, selectable: true, children: item.text })] })), [styles]);
    return (_jsxs(SafeAreaView, { style: styles.container, edges: ['top'], children: [_jsx(ScreenHeader, { title: "Acknowledgements", leftAccessory: back, showSettings: false }), _jsx(FlatList, { testID: "acknowledgements-list", data: notices.packages, keyExtractor: keyOf, renderItem: renderItem, contentContainerStyle: styles.list, initialNumToRender: 6, ListHeaderComponent: _jsx(Text, { style: styles.intro, children: "Kairo is built with these open source packages. Each is shared under the license that follows its name." }) })] }));
}
