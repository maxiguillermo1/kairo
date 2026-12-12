import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * @fileoverview Signed-in account panel with sync status and account actions.
 * @module features/account/components/AccountSignedInPanel
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Switch, Text, View } from 'react-native';
import { getSettings, setSyncJournalNotes } from '@/storage';
import { logger } from '@/security';
import { GroupedRow, GroupedSection } from '@/components';
import { syncStatusLabel } from '../syncStatusLabel';
import { confirmSignOut } from '../confirmSignOut';
import { borderRadius, spacing, typography, useAppTheme } from '@/theme';
function syncStatusSymbol(status) {
    switch (status) {
        case 'syncing':
            return { name: 'sync-outline', color: '#007AFF' };
        case 'saved':
            return { name: 'checkmark-circle-outline', color: '#34C759' };
        case 'offline':
            return { name: 'cloud-offline-outline', color: '#FF9500' };
        case 'error':
            return { name: 'alert-circle-outline', color: '#FF3B30' };
        default:
            return { name: 'cloud-done-outline', color: '#34C759' };
    }
}
export function AccountSignedInPanel({ user, syncStatus, syncDetail, refreshing, onRefreshSync, onPrepareSignOut, onSignOut, onDeleteAccount, }) {
    const { system: s } = useAppTheme();
    const statusCopy = syncStatusLabel(syncStatus, syncDetail);
    const statusIcon = syncStatusSymbol(syncStatus);
    const styles = useMemo(() => StyleSheet.create({
        successCard: {
            marginHorizontal: spacing[4],
            marginBottom: spacing[4],
            padding: spacing[4],
            borderRadius: borderRadius.xl,
            backgroundColor: s.secondaryBackground,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: s.separator,
        },
        successTitle: {
            ...typography.title3,
            color: s.label,
            marginBottom: spacing[1],
        },
        successBody: {
            ...typography.subhead,
            color: s.secondaryLabel,
            lineHeight: 21,
        },
        syncRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing[2],
        },
    }), [s]);
    const [checkingSignOut, setCheckingSignOut] = useState(false);
    const [syncNotes, setSyncNotes] = useState(null);
    useEffect(() => {
        let mounted = true;
        void getSettings().then((settings) => {
            if (mounted)
                setSyncNotes(settings.syncJournalNotes === true);
        });
        return () => {
            mounted = false;
        };
    }, []);
    const handleSyncNotes = useCallback((enabled) => {
        setSyncNotes(enabled);
        void setSyncJournalNotes(enabled).catch(() => {
            logger.warn('account.syncJournalNotes.failed');
            setSyncNotes(!enabled);
            Alert.alert('Could not change this setting', 'Please try again.');
        });
    }, []);
    const handleSignOut = useCallback(() => {
        void confirmSignOut({ prepareSignOut: onPrepareSignOut, signOutUser: onSignOut, onCheckingChange: setCheckingSignOut });
    }, [onPrepareSignOut, onSignOut]);
    const handleDeleteAccount = useCallback(() => {
        Alert.alert('Delete account', 'This permanently deletes your Kairo account, all cloud journal data, and the photos on your days on this iPhone. This cannot be undone.', [
            { text: 'Cancel', style: 'cancel' },
            {
                text: 'Delete',
                style: 'destructive',
                onPress: () => {
                    void (async () => {
                        const result = await onDeleteAccount();
                        if (!result.ok)
                            Alert.alert('Delete failed', result.message ?? 'Please try again.');
                    })();
                },
            },
        ]);
    }, [onDeleteAccount]);
    return (_jsxs(_Fragment, { children: [_jsxs(View, { style: styles.successCard, accessibilityRole: "summary", children: [_jsx(Text, { style: styles.successTitle, allowFontScaling: true, maxFontSizeMultiplier: 1.3, children: "You're signed in" }), _jsx(Text, { style: styles.successBody, allowFontScaling: true, maxFontSizeMultiplier: 1.35, children: syncNotes
                            ? "Your moods, journal notes, habits, goals and reminders back up to Kairo’s cloud. This device keeps its own copy for offline use."
                            : "Your moods, habits, goals and reminders back up to Kairo’s cloud. Journal notes stay on each device." })] }), _jsxs(GroupedSection, { header: "ACCOUNT", children: [_jsx(GroupedRow, { symbol: { name: 'mail-outline', wellColor: s.blue }, label: "Email", value: user.email ?? 'Apple / Google account', showChevron: false, isFirst: true }), _jsx(GroupedRow, { symbol: { name: statusIcon.name, wellColor: statusIcon.color }, label: "Sync", showChevron: false, right: _jsxs(View, { style: styles.syncRow, children: [syncStatus === 'syncing' || refreshing ? (_jsx(ActivityIndicator, { color: s.blue, size: "small" })) : null, _jsx(Text, { style: { ...typography.body, color: s.secondaryLabel, maxWidth: 180 }, numberOfLines: 2, allowFontScaling: true, children: statusCopy })] }), isLast: true })] }), _jsx(GroupedSection, { header: "JOURNAL NOTES", footer: syncNotes
                    ? "Notes from every device signed in to this account upload with your moods. Turn this off to remove them from the cloud. Each device keeps its own."
                    : "Notes stay on each device. Signing out or deleting the app deletes this device’s notes unless you export your data first. Turn this on to back up the notes on every device signed in to this account.", children: _jsx(GroupedRow, { symbol: { name: 'document-text-outline', wellColor: s.indigo }, label: "Sync journal notes", showChevron: false, isFirst: true, isLast: true, right: (_jsx(Switch, { value: syncNotes === true, disabled: syncNotes === null, onValueChange: handleSyncNotes, trackColor: { false: s.gray5, true: s.green }, ios_backgroundColor: s.gray5, accessibilityLabel: "Sync journal notes", accessibilityState: { checked: syncNotes === true, disabled: syncNotes === null } })) }) }), _jsxs(GroupedSection, { children: [_jsx(GroupedRow, { symbol: { name: 'refresh-outline', wellColor: s.teal }, label: "Sync now", showChevron: false, onPress: refreshing ? undefined : () => void onRefreshSync(), accessibilityState: { disabled: refreshing, busy: refreshing }, right: refreshing ? _jsx(ActivityIndicator, { color: s.blue }) : undefined, isFirst: true }), _jsx(GroupedRow, { symbol: { name: 'log-out-outline', wellColor: s.orange }, label: "Sign out", destructive: true, showChevron: false, onPress: checkingSignOut ? undefined : handleSignOut, accessibilityState: { disabled: checkingSignOut, busy: checkingSignOut }, right: checkingSignOut ? _jsx(ActivityIndicator, { color: s.blue }) : undefined }), _jsx(GroupedRow, { symbol: { name: 'trash-outline', wellColor: s.red }, label: "Delete account", destructive: true, showChevron: false, onPress: handleDeleteAccount, isLast: true })] }), _jsx(Text, { style: {
                    ...typography.footnote,
                    color: s.secondaryLabel,
                    paddingHorizontal: spacing[4],
                    paddingTop: spacing[2],
                    lineHeight: 17,
                }, allowFontScaling: true, maxFontSizeMultiplier: 1.35, children: "Synced data is stored in Supabase, encrypted in transit, and only your account can read it through the app. It is not end-to-end encrypted." })] }));
}
