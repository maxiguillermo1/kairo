import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * @fileoverview One photo for a day, under the note in the day editors (decision 24).
 * The photo stays on this phone. It saves when picked, apart from the editor's Save.
 * @module components/mood/DayPhoto
 */
import React, { useCallback, useMemo } from 'react';
import { ActivityIndicator, Alert, Image, StyleSheet, Text, View } from 'react-native';
import { spacing, borderRadius, typography, useAppTheme } from '../../theme';
import { useDayPhoto } from '../../hooks/useDayPhoto';
import { Touchable } from '../../system/touchable';
import { haptics } from '../../system/haptics';
export const DayPhoto = React.memo(function DayPhoto({ date }) {
    const { system: s } = useAppTheme();
    const { status, photo, choose, remove } = useDayPhoto(date);
    const styles = useMemo(() => StyleSheet.create({
        sectionLabel: {
            ...typography.footnote,
            color: s.secondaryLabel,
            textTransform: 'uppercase',
            marginBottom: spacing[2],
            marginTop: spacing[6],
        },
        add: {
            backgroundColor: s.secondaryBackground,
            borderRadius: borderRadius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: s.separator,
            paddingHorizontal: spacing[4],
            paddingVertical: spacing[4],
            minHeight: 44,
            justifyContent: 'center',
        },
        addText: {
            ...typography.body,
            color: s.blue,
        },
        caption: {
            ...typography.footnote,
            color: s.tertiaryLabel,
            marginTop: spacing[2],
        },
        frame: {
            borderRadius: borderRadius.lg,
            overflow: 'hidden',
            backgroundColor: s.secondaryBackground,
            aspectRatio: 4 / 3,
            alignItems: 'center',
            justifyContent: 'center',
        },
        image: {
            width: '100%',
            height: '100%',
        },
        busy: {
            ...StyleSheet.absoluteFillObject,
            alignItems: 'center',
            justifyContent: 'center',
        },
        pressedOpacity: { opacity: 0.7 },
    }), [s]);
    const pick = useCallback(async () => {
        const outcome = await choose();
        if (outcome === 'saved')
            haptics.success();
        if (outcome === 'failed')
            Alert.alert('Photo not saved', 'Kairo could not keep that photo. Please try again.');
    }, [choose]);
    const removeNow = useCallback(async () => {
        if ((await remove()) === 'failed')
            Alert.alert('Photo not removed', 'Please try again.');
    }, [remove]);
    const openOptions = useCallback(() => {
        Alert.alert('Photo', 'This copy is kept in Kairo on this iPhone. Your photo library is not changed.', [
            { text: 'Choose Another', onPress: () => void pick() },
            { text: 'Remove Photo', style: 'destructive', onPress: () => void removeNow() },
            { text: 'Cancel', style: 'cancel' },
        ]);
    }, [pick, removeNow]);
    const saving = status === 'saving';
    return (_jsxs(_Fragment, { children: [_jsx(Text, { style: styles.sectionLabel, allowFontScaling: true, maxFontSizeMultiplier: 1.28, children: "Photo" }), status === 'none' ? (_jsxs(_Fragment, { children: [_jsx(Touchable, { onPress: pick, accessibilityRole: "button", accessibilityLabel: "Add a photo", accessibilityHint: "Opens your photo library. Kairo sees only the photo you pick, and keeps it on this iPhone", style: ({ pressed }) => [styles.add, pressed ? styles.pressedOpacity : null], children: _jsx(Text, { style: styles.addText, maxFontSizeMultiplier: 1.3, children: "Add a photo" }) }), _jsx(Text, { style: styles.caption, maxFontSizeMultiplier: 1.3, children: "Stays on this iPhone. Never synced." })] })) : null, status === 'shown' || saving ? (_jsx(Touchable, { onPress: openOptions, disabled: saving, accessibilityRole: "imagebutton", accessibilityLabel: saving ? 'Saving the photo' : 'Photo for this day', accessibilityHint: "Choose another photo or remove this one", accessibilityState: { busy: saving, disabled: saving }, scaleTo: 0.995, style: styles.frame, children: _jsxs(_Fragment, { children: [photo ? _jsx(Image, { source: { uri: photo.uri }, style: styles.image, resizeMode: "cover", accessibilityIgnoresInvertColors: true }) : null, saving ? _jsx(View, { style: styles.busy, children: _jsx(ActivityIndicator, {}) }) : null] }) })) : null] }));
});
