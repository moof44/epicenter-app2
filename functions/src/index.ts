import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { sendNotificationsToRoles } from './helpers/notifier';
import { runDailyInBodyComplianceNotification } from './inbody-compliance';
import { evaluateAttendance } from './utils/attendance-evaluator';

admin.initializeApp();

/**
 * Creates a new staff account.
 * This function must be called by an ADMIN user.
 */
export const createStaffAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || !context.auth.token.roles.includes('ADMIN')) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only admins can create new accounts.'
        );
    }

    const { email, password, displayName, roles, profileData } = data;

    // Basic Validation
    if (!email || !password || !displayName || !roles || !Array.isArray(roles) || roles.length === 0) {
        throw new functions.https.HttpsError(
            'invalid-argument',
            'Missing required fields: email, password, displayName, roles.'
        );
    }

    try {
        // 2. Create Auth User
        const userRecord = await admin.auth().createUser({
            email,
            password,
            displayName,
        });

        const uid = userRecord.uid;

        // 3. Set Custom Claims for Roles
        await admin.auth().setCustomUserClaims(uid, { roles });

        // 4. Save Profile to Firestore
        const userDoc = {
            uid,
            email,
            displayName,
            roles,
            isActive: true,
            ...profileData, // phone, address, etc.
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
        };

        await admin.firestore().collection('users').doc(uid).set(userDoc);

        return { success: true, uid };

    } catch (error: any) {
        console.error('Error creating staff account:', error);
        if (error.code === 'auth/email-already-exists') {
            throw new functions.https.HttpsError('already-exists', 'The email address is already in use.');
        }
        throw new functions.https.HttpsError('internal', 'Unable to create account.', error);
    }
});

/**
 * Updates an existing staff account.
 * This function must be called by an ADMIN user.
 */
export const updateStaffAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || !context.auth.token.roles.includes('ADMIN')) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only admins can update accounts.'
        );
    }

    const { uid, password, displayName, roles, profileData } = data;

    if (!uid) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: uid.');
    }

    try {
        // 2. Update Auth User (if password or displayName changed)
        const updateRequest: admin.auth.UpdateRequest = {};
        if (password) updateRequest.password = password;
        if (displayName) updateRequest.displayName = displayName;

        if (Object.keys(updateRequest).length > 0) {
            await admin.auth().updateUser(uid, updateRequest);
        }

        // 3. Update Custom Claims (if roles changed)
        if (roles && Array.isArray(roles)) {
            await admin.auth().setCustomUserClaims(uid, { roles });
        }

        // 4. Update Firestore Profile
        // We use merge: true implicitly by using update() or just partial object
        // NOTE: If roles is NOT provided, we shouldn't wipe it.
        const firestoreUpdate: any = {};
        if (displayName) firestoreUpdate.displayName = displayName;
        if (roles) firestoreUpdate.roles = roles;
        if (profileData) {
            // Flatten profile data or just spread it if structure matches
            // We assume profileData fields are top-level or match User model
            if (profileData.phone) firestoreUpdate.phone = profileData.phone;
            if (profileData.address) firestoreUpdate.address = profileData.address;
        }

        firestoreUpdate.updatedAt = admin.firestore.FieldValue.serverTimestamp();

        await admin.firestore().collection('users').doc(uid).update(firestoreUpdate);

        return { success: true, uid };

    } catch (error: any) {
        console.error('Error updating staff account:', error);
        throw new functions.https.HttpsError('internal', 'Unable to update account.', error);
    }
});

/**
 * Deletes a staff account.
 * This function must be called by an ADMIN user.
 */
/**
 * Toggles the status of a staff account (Soft Delete).
 * This function must be called by an ADMIN user.
 */
export const toggleStaffStatus = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || !context.auth.token.roles.includes('ADMIN')) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only admins can change account status.'
        );
    }

    const { uid, isActive } = data;

    if (!uid || typeof isActive !== 'boolean') {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required fields: uid, isActive.');
    }

    try {
        // 2. Toggle Auth User Disabled State
        // if isActive is true, we want disabled to be false
        await admin.auth().updateUser(uid, {
            disabled: !isActive
        });

        // 3. Update Firestore Profile Status
        await admin.firestore().collection('users').doc(uid).update({
            isActive: isActive,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        return { success: true, uid, isActive };

    } catch (error: any) {
        console.error('Error toggling staff status:', error);
        throw new functions.https.HttpsError('internal', 'Unable to change account status.', error);
    }
});

/**
 * Forcefully logs out all users by revoking refresh tokens and updating a global timestamp.
 * This function must be called by an ADMIN user.
 */
export const emergencyLogoutAll = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || !context.auth.token.roles.includes('ADMIN')) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only admins can perform emergency logout.'
        );
    }

    try {
        // 2. Revoke Refresh Tokens for ALL Users
        // Note: listUsers() retrieves max 1000 users at a time. For large scale, we need pagination.
        // For this project size, we'll assume < 1000 or iterate if needed.
        let nextPageToken;
        let count = 0;

        do {
            const listUsersResult = await admin.auth().listUsers(1000, nextPageToken);
            const uids = listUsersResult.users.map(u => u.uid);

            // Revoke tokens in parallel batches
            // Note: revokeRefreshTokens is per user.
            await Promise.all(uids.map(uid => admin.auth().revokeRefreshTokens(uid)));

            count += uids.length;
            nextPageToken = listUsersResult.pageToken;
        } while (nextPageToken);

        // 3. Update Global Signal in Firestore
        // This triggers the client-side listener to logout immediately.
        await admin.firestore().collection('system').doc('settings').set({
            minAuthTimestamp: admin.firestore.FieldValue.serverTimestamp(),
            lastEmergencyLogoutBy: context.auth.uid,
            lastEmergencyLogoutAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        return { success: true, userCount: count };

    } catch (error: any) {
        console.error('Error in emergency logout:', error);
        throw new functions.https.HttpsError('internal', 'Emergency logout failed.', error);
    }
});

/**
 * Core helper to provision or link a Member Portal account for a member.
 * Shared by both automated triggers (onCreate/onUpdate) and the callable function.
 */
export async function provisionMemberPortalAccount(memberId: string, memberData: any): Promise<{ success: boolean; uid?: string; alreadyExisted?: boolean }> {
    const phone = memberData.contactNumber;
    const birthdayVal = memberData.birthday;

    if (!phone) {
        throw new Error('Member does not have a contact number registered.');
    }
    if (!birthdayVal) {
        throw new Error('Member does not have a birthdate registered.');
    }

    // Normalize Phone Number (strip non-digits, replace starting +63 or 63 with 0)
    let cleanPhone = String(phone).replace(/\D/g, '');
    if (cleanPhone.startsWith('63')) {
        cleanPhone = '0' + cleanPhone.substring(2);
    } else if (cleanPhone.length === 10 && cleanPhone.startsWith('9')) {
        cleanPhone = '0' + cleanPhone;
    }

    if (cleanPhone.length !== 11) {
        throw new Error(`Invalid phone number format: "${phone}". Must be an 11-digit mobile number.`);
    }

    // Format Birthday PIN (from Firestore Date/Timestamp to MMDDYYYY string in GMT+8)
    let birthdayDate: Date;
    if (birthdayVal.toDate && typeof birthdayVal.toDate === 'function') {
        birthdayDate = birthdayVal.toDate();
    } else {
        birthdayDate = new Date(birthdayVal);
    }

    if (isNaN(birthdayDate.getTime())) {
        throw new Error('Invalid birthdate format registered.');
    }

    // Adjust to GMT+8 (Philippines timezone) to prevent UTC date shift
    const phOffset = 8 * 60 * 60 * 1000; 
    const localDate = new Date(birthdayDate.getTime() + phOffset);

    const mm = String(localDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(localDate.getUTCDate()).padStart(2, '0');
    const yyyy = String(localDate.getUTCFullYear());
    const birthdayPin = `${mm}${dd}${yyyy}`; // MMDDYYYY PIN

    const email = `${cleanPhone}@epicentergym.ph`;
    const db = admin.firestore();
    const memberRef = db.collection('members').doc(memberId);

    // Check if user already exists in Auth
    let userRecord: admin.auth.UserRecord;
    try {
        userRecord = await admin.auth().getUserByEmail(email);
        
        // If user exists, link portalUid in member doc
        const portalUid = userRecord.uid;
        await memberRef.update({ portalUid, portalStatus: 'Active' });
        
        // Ensure the user's Firestore profile exists
        const userDocRef = db.collection('users').doc(portalUid);
        const userDocSnap = await userDocRef.get();
        if (!userDocSnap.exists) {
            await userDocRef.set({
                uid: portalUid,
                email,
                displayName: memberData.name || '',
                roles: ['MEMBER'],
                memberId,
                isActive: true,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
        }

        return { success: true, uid: portalUid, alreadyExisted: true };
    } catch (authError: any) {
        if (authError.code !== 'auth/user-not-found') {
            throw authError;
        }
        
        // Create a new Firebase Auth user
        userRecord = await admin.auth().createUser({
            email,
            password: birthdayPin,
            displayName: memberData.name || '',
        });

        const uid = userRecord.uid;

        // Set MEMBER custom claim
        await admin.auth().setCustomUserClaims(uid, { roles: ['MEMBER'] });

        // Create Firestore users document
        await db.collection('users').doc(uid).set({
            uid,
            email,
            displayName: memberData.name || '',
            roles: ['MEMBER'],
            memberId,
            isActive: true,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        // Backlink portalUid in members doc
        await memberRef.update({ portalUid: uid, portalStatus: 'Active' });

        return { success: true, uid };
    }
}

/**
 * Automatically provisions a Member Portal account whenever a new member is created.
 */
export const onMemberCreatedAutoPortal = functions.firestore
    .document('/members/{memberId}')
    .onCreate(async (snapshot, context) => {
        const memberId = context.params.memberId;
        const memberData = snapshot.data() || {};

        if (!memberData.contactNumber || !memberData.birthday) {
            console.log(`[onMemberCreatedAutoPortal] Member ${memberId} is missing phone or birthday. Skipping portal account auto-creation.`);
            return;
        }

        try {
            const result = await provisionMemberPortalAccount(memberId, memberData);
            console.log(`[onMemberCreatedAutoPortal] Successfully auto-provisioned portal account for member ${memberId} (UID: ${result.uid}).`);
        } catch (err: any) {
            console.error(`[onMemberCreatedAutoPortal] Failed to auto-provision portal account for member ${memberId}:`, err);
        }
    });

/**
 * Automatically provisions a Member Portal account if a member's phone or birthday was updated and they lack a portal account.
 */
export const onMemberUpdatedAutoPortal = functions.firestore
    .document('/members/{memberId}')
    .onUpdate(async (change, context) => {
        const after = change.after.data() || {};
        const memberId = context.params.memberId;

        // If member already has an active portal account, skip
        if (after.portalUid && after.portalStatus === 'Active') {
            return;
        }

        // Check if phone and birthday are now present
        if (after.contactNumber && after.birthday) {
            try {
                const result = await provisionMemberPortalAccount(memberId, after);
                console.log(`[onMemberUpdatedAutoPortal] Successfully auto-provisioned portal account on update for member ${memberId} (UID: ${result.uid}).`);
            } catch (err: any) {
                console.error(`[onMemberUpdatedAutoPortal] Failed to auto-provision portal account on update for member ${memberId}:`, err);
            }
        }
    });

/**
 * Creates a new portal account for a member.
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const createMemberPortalAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check: Must be authenticated and have staff role
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can create member portal accounts.'
        );
    }

    const { memberId } = data;
    if (!memberId) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: memberId.');
    }

    try {
        const db = admin.firestore();
        const memberRef = db.collection('members').doc(memberId);
        const memberSnap = await memberRef.get();
        if (!memberSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'Member not found.');
        }

        const memberData = memberSnap.data() || {};
        return await provisionMemberPortalAccount(memberId, memberData);
    } catch (error: any) {
        console.error('Error creating member portal account:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to create member portal account.', error);
    }
});

/**
 * Generates a short-lived custom token for auto-logging in via QR code.
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const generatePortalLoginToken = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check: Must be authenticated and have staff role
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can generate login tokens.'
        );
    }

    const { memberId } = data;
    if (!memberId) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: memberId.');
    }

    try {
        const db = admin.firestore();

        // Get member doc to retrieve portalUid
        const memberSnap = await db.collection('members').doc(memberId).get();
        if (!memberSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'Member not found.');
        }

        const memberData = memberSnap.data() || {};
        const portalUid = memberData.portalUid;

        if (!portalUid) {
            throw new functions.https.HttpsError('failed-precondition', 'Member does not have a portal account created yet.');
        }

        // Generate Custom Login Token (JWT valid for 5 mins by default)
        const customToken = await admin.auth().createCustomToken(portalUid);

        return { success: true, token: customToken };
    } catch (error: any) {
        console.error('Error generating login token:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to generate login token.', error);
    }
});

/**
 * Uploads a Member Progress Body Composition Scan Report image to Firebase Storage.
 * Bypasses browser CORS constraints and secures upload with staff authentication.
 */
export const uploadMemberProgressScan = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check: Must be authenticated and have staff role
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can upload progress scan reports.'
        );
    }

    const { memberId, fileBase64, fileName, contentType } = data;
    if (!memberId || !fileBase64) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required fields: memberId, fileBase64.');
    }

    try {
        const bucket = admin.storage().bucket();
        // Strip data URI prefix if present
        const base64Data = fileBase64.replace(/^data:image\/\w+;base64,/, '');
        const buffer = Buffer.from(base64Data, 'base64');
        const timestamp = Date.now();
        const safeName = String(fileName || 'scan.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
        const storagePath = `members/${memberId}/scans/${timestamp}_${safeName}`;
        const file = bucket.file(storagePath);

        const downloadToken = require('crypto').randomUUID();

        await file.save(buffer, {
            metadata: {
                contentType: contentType || 'image/jpeg',
                metadata: {
                    firebaseStorageDownloadTokens: downloadToken,
                    memberId,
                    uploadedAt: new Date().toISOString()
                }
            }
        });

        // Generate public media download URL
        const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(storagePath)}?alt=media&token=${downloadToken}`;

        // Immediately update member doc with latestScanImageUrl and hasPendingProgressScan
        await admin.firestore().collection('members').doc(memberId).set({
            hasPendingProgressScan: true,
            latestScanImageUrl: downloadUrl,
            pendingProgressScanUrl: downloadUrl,
            pendingProgressDate: new Date()
        }, { merge: true });

        return {
            success: true,
            downloadUrl,
            storagePath
        };
    } catch (err: any) {
        console.error('Error uploading member progress scan:', err);
        throw new functions.https.HttpsError('internal', err.message || 'Failed to upload progress scan report.', err);
    }
});

/**
 * Triggered when a new store sale transaction is completed.
 * Writes a formatted message to the global chat room.
 */
export const onTransactionCreated = functions.firestore.document('/transactions/{transactionId}').onCreate(async (snapshot, context) => {
    // Individual POS transactions are recorded in /transactions and silent in chat to prevent notification/chat fatigue.
    // Major operational events (Shift summaries, Discrepancies, Voids) are broadcast below.
});

/**
 * Triggered when a transaction is updated (specifically voided).
 * Writes a warning message to the global chat room and alerts managers.
 */
export const onTransactionUpdated = functions.firestore.document('/transactions/{transactionId}').onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    const db = admin.firestore();

    if (before.status !== 'VOID' && after.status === 'VOID') {
        const content = `⚠️ **Sale Voided** by **${after.voidedBy || 'Staff'}**! Sale ID: #${context.params.transactionId.slice(0, 8)}. Reason: ${after.voidReason || 'None'}`;
        await db.collection('chats/global/messages').add({
            senderId: 'system',
            senderName: 'GymBot',
            senderAvatar: '',
            content,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'system',
            metadata: {
                transactionType: 'STORE_SALE_VOIDED',
                referencedId: context.params.transactionId,
                amount: after.totalAmount
            }
        });

        // Trigger manager/admin notifications
        await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
            title: '⚠️ Transaction Voided',
            body: `Sale #${context.params.transactionId.slice(0, 8)} was voided by ${after.voidedBy || 'Staff'}. Reason: ${after.voidReason || 'None'}`,
            type: 'warning',
            actionUrl: '/store/transactions',
            metadata: {
                triggeredBy: after.voidedBy,
                itemId: context.params.transactionId
            }
        });
    }
});

/**
 * Triggered when a shift is opened.
 * Reconciles starting float with the last closed shift, alerts ADMIN/MANAGER on mismatch, and writes an opening log message to the global chat.
 */
export const onShiftCreated = functions.firestore.document('/shifts/{shiftId}').onCreate(async (snapshot, context) => {
    const shift = snapshot.data() || {};
    if (shift.status === 'OPEN') {
        const db = admin.firestore();
        const openingBalance = Number(shift.openingBalance) || 0;

        // Query the most recently closed shift to verify handover continuity
        const lastClosedQuery = await db.collection('shifts')
            .where('status', '==', 'CLOSED')
            .orderBy('endTime', 'desc')
            .limit(1)
            .get();

        let handoverNote = '';
        let hasHandoverMismatch = false;

        if (!lastClosedQuery.empty) {
            const prevDoc = lastClosedQuery.docs[0].data();
            const prevClosingBalance = Number(prevDoc.actualClosingBalance !== null && prevDoc.actualClosingBalance !== undefined ? prevDoc.actualClosingBalance : prevDoc.expectedClosingBalance) || 0;
            const prevClosedBy = prevDoc.closedBy || 'Staff';

            const handoverDiff = Math.round((openingBalance - prevClosingBalance) * 100) / 100;

            if (Math.abs(handoverDiff) > 0.01) {
                hasHandoverMismatch = true;
                const diffStr = handoverDiff > 0 ? `+₱${handoverDiff.toFixed(2)}` : `-₱${Math.abs(handoverDiff).toFixed(2)}`;
                handoverNote = ` ⚠️ *Note: Mismatches previous shift close of ₱${prevClosingBalance.toFixed(2)} (${diffStr})*`;

                // Send instant warning notification to ADMIN and MANAGER
                await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
                    title: '⚠️ Shift Handover Mismatch Alert',
                    body: `Shift opened by ${shift.openedBy || 'Staff'} with ₱${openingBalance.toFixed(2)}, but previous shift (${prevClosedBy}) closed with ₱${prevClosingBalance.toFixed(2)} (Diff: ${diffStr}).`,
                    type: 'warning',
                    actionUrl: '/store/reports',
                    metadata: {
                        triggeredBy: shift.openedBy || 'Staff',
                        itemId: context.params.shiftId,
                        prevShiftId: lastClosedQuery.docs[0].id,
                        handoverDiff
                    }
                });
            } else {
                handoverNote = ' *(✓ Matches previous shift close)*';
            }
        }

        const content = `🔓 **Shift Opened** by **${shift.openedBy || 'Staff'}**. Starting Float: **₱${openingBalance.toFixed(2)}**.${handoverNote}`;
        await db.collection('chats/global/messages').add({
            senderId: 'system',
            senderName: 'GymBot',
            senderAvatar: '',
            content,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'system',
            metadata: {
                transactionType: 'SHIFT_OPENED',
                referencedId: context.params.shiftId,
                amount: openingBalance,
                hasHandoverMismatch
            }
        });
    }
});

/**
 * Triggered when a shift is updated.
 * Handles shift closures and cash register movements (expenses, float additions).
 */
export const onShiftUpdated = functions.firestore.document('/shifts/{shiftId}').onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    const db = admin.firestore();

    // 1. Shift Closing detection
    if (before.status === 'OPEN' && after.status === 'CLOSED') {
        const content = `🔒 **Shift Closed** by **${after.closedBy || 'Staff'}**. Expected: **₱${after.expectedClosingBalance}** | Actual: **₱${after.actualClosingBalance}** | Discrepancy: **₱${after.discrepancy || 0}** (Sales: ₱${after.totalSales || 0}).`;
        await db.collection('chats/global/messages').add({
            senderId: 'system',
            senderName: 'GymBot',
            senderAvatar: '',
            content,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'system',
            metadata: {
                transactionType: 'SHIFT_CLOSED',
                referencedId: context.params.shiftId,
                amount: after.discrepancy || 0
            }
        });

        // Trigger discrepancy alert notification if discrepancy exists
        if (after.discrepancy && Math.abs(after.discrepancy) > 0.01) {
            await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
                title: 'Shift Closed - Discrepancy Alert',
                body: `Shift closed by ${after.closedBy || 'Staff'} with a discrepancy of ₱${after.discrepancy}.`,
                type: 'alert',
                actionUrl: '/store/reports',
                metadata: {
                    triggeredBy: after.closedBy,
                    itemId: context.params.shiftId
                }
            });
        }
    }

    // 2. Cash transactions (Expense, Float In/Out) detection
    const beforeTx = before.transactions || [];
    const afterTx = after.transactions || [];

    if (afterTx.length > beforeTx.length) {
        const newTxs = afterTx.slice(beforeTx.length);
        for (const tx of newTxs) {
            // Skip 'Sale' as it is handled by the transactions trigger
            if (tx.type === 'Sale') continue;

            let prefix = '';
            let txType: any = '';
            if (tx.type === 'Expense') {
                prefix = '💸 **Cash Outflow (Expense)**';
                txType = 'CASH_EXPENSE';
            } else if (tx.type === 'Float_In') {
                prefix = '💵 **Cash Inflow (Float In)**';
                txType = 'CASH_FLOAT';
            } else if (tx.type === 'Float_Out') {
                prefix = '💸 **Cash Outflow (Float Out)**';
                txType = 'CASH_FLOAT';
            }

            if (prefix) {
                const content = `${prefix} recorded by **${tx.performedBy || 'Staff'}**. Amount: **₱${tx.amount}** | Reason: **${tx.reason || 'None'}**.`;
                await db.collection('chats/global/messages').add({
                    senderId: 'system',
                    senderName: 'GymBot',
                    senderAvatar: '',
                    content,
                    timestamp: admin.firestore.FieldValue.serverTimestamp(),
                    type: 'system',
                    metadata: {
                        transactionType: txType,
                        referencedId: context.params.shiftId,
                        amount: tx.amount
                    }
                });
            }
        }
    }
});

/**
 * Triggered when a staff attendance record is created or updated.
 * Notifies Admins and Managers when a check-in time adjustment is requested.
 */
export const onStaffAttendanceAdjustment = functions.firestore.document('/staff_attendance/{attendanceId}').onWrite(async (change, context) => {
    const before = change.before?.data() || {};
    const after = change.after?.data() || {};

    // Only trigger when adjustment is requested and status is PENDING (and wasn't already pending)
    if (after.adjustmentRequested === true && after.adjustmentStatus === 'PENDING' && before.adjustmentStatus !== 'PENDING') {
        const staffName = after.staffName || 'Staff Member';
        const dateStr = after.date || 'Today';
        const reason = after.adjustmentReason || 'No reason provided';

        await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
            title: '⏱️ Time Adjustment Requested',
            body: `${staffName} requested check-in adjustment for ${dateStr}. Reason: ${reason}`,
            type: 'warning',
            actionUrl: '/staff-attendance',
            metadata: {
                staffId: after.staffId,
                attendanceId: context.params.attendanceId
            }
        });
    }
});

/**
 * Triggered when a member registers check-in attendance.
 * Evaluates gamified attendance streak silently without spamming notifications or chat.
 */
export const onMemberCheckInNotification = functions.firestore.document('/attendance/{attendanceId}').onCreate(async (snapshot, context) => {
    const attendance = snapshot.data() || {};
    const db = admin.firestore();

    // --- Gamified Attendance Evaluation (Non-blocking) ---
    try {
        const memberId = attendance.memberId;
        const newDateStr = attendance.date;
        if (memberId && newDateStr) {
            const memberRef = db.collection('members').doc(memberId);
            const memberSnap = await memberRef.get();
            const memberData = memberSnap.data() || {};

            const manilaDateStr = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila' });
            const manilaDate = new Date(manilaDateStr);

            // 1. Calculate Incremental Streak
            let lastCheckInDateStr = memberData.lastCheckInDate;
            let currentStreak = memberData.attendanceStreak || 0;

            // Auto-heal fallback if lastCheckInDate is missing
            if (!lastCheckInDateStr) {
                const pastAttendance = await db.collection('attendance')
                    .where('memberId', '==', memberId)
                    .orderBy('checkInTime', 'desc')
                    .limit(2)
                    .get();
                
                if (pastAttendance.size > 1) {
                    // Item 0 is the current check-in (just created), Item 1 is the previous check-in
                    lastCheckInDateStr = pastAttendance.docs[1].data().date;
                }
            }

            if (lastCheckInDateStr) {
                const dNew = new Date(newDateStr);
                const dLast = new Date(lastCheckInDateStr);
                const diffTime = Math.abs(dNew.getTime() - dLast.getTime());
                const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

                if (diffDays === 0) {
                    // Double check-in today: streak remains unchanged
                } else if (diffDays === 1 || diffDays === 2) {
                    // Next day or 1-day rest day pause: increment streak
                    currentStreak += 1;
                } else {
                    // Missed more than one day: streak resets to 1
                    currentStreak = 1;
                }
            } else {
                // First check-in ever
                currentStreak = 1;
            }

            // 2. 90-Day sliding window for active Tier Badges
            const ninetyDaysAgo = new Date(manilaDate);
            ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

            const attendance90Snap = await db.collection('attendance')
                .where('memberId', '==', memberId)
                .where('checkInTime', '>=', ninetyDaysAgo)
                .get();

            const dates90 = attendance90Snap.docs
                .map(doc => doc.data().date)
                .filter(Boolean);

            const countVisits = (days: number): number => {
                const limitDate = new Date(manilaDate);
                limitDate.setDate(limitDate.getDate() - (days - 1));
                const limitStr = limitDate.toISOString().split('T')[0];
                return dates90.filter(d => d >= limitStr && d <= newDateStr).length;
            };

            const visits30 = countVisits(30);
            const visits60 = countVisits(60);
            const visits90 = countVisits(90);

            let badgeLevel = 0;
            if (visits30 >= 11) {
                badgeLevel = 1;
                if (visits60 >= 22) {
                    badgeLevel = 2;
                    if (visits90 >= 33) {
                        badgeLevel = 3;
                    }
                }
            }

            // 3. Incremental Monthly Badge Check
            const earnedMonthlyBadges = memberData.earnedMonthlyBadges || [];
            const currentYearMonth = newDateStr.substring(0, 7);

            if (!earnedMonthlyBadges.includes(currentYearMonth)) {
                // Query only current month check-ins
                const startOfMonth = new Date(manilaDate.getFullYear(), manilaDate.getMonth(), 1);
                const monthSnap = await db.collection('attendance')
                    .where('memberId', '==', memberId)
                    .where('checkInTime', '>=', startOfMonth)
                    .get();

                if (monthSnap.size >= 4) {
                    earnedMonthlyBadges.push(currentYearMonth);
                }
            }

            // Update member profile
            await memberRef.update({
                attendanceBadgeLevel: badgeLevel,
                attendanceStreak: currentStreak,
                earnedMonthlyBadges: earnedMonthlyBadges,
                lastCheckInDate: newDateStr
            });

            console.log(`[Optimized] Successfully updated badges/streak for member ${memberId}: streak=${currentStreak}, badge=${badgeLevel}, lastCheckInDate=${newDateStr}`);
        }
    } catch (err) {
        console.error('Error evaluating member attendance gamification:', err);
    }
});

/**
 * Scheduled nightly function (running at 9:00 PM) to aggregate the day's operations
 * (total sales, check-ins, register discrepancies) and notify admins/managers.
 */
export const onDailySummaryReport = functions.pubsub.schedule('0 21 * * *')
    .timeZone('Asia/Manila') // Match local timezone
    .onRun(async (context) => {
        const db = admin.firestore();
        // Resolve timezone-safe local date boundary for Asia/Manila (GMT+8)
        const dateStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
        const todayLocalStart = new Date(`${dateStr}T00:00:00+08:00`);
        
        try {
            // 1. Query today's sales transactions
            const txsSnap = await db.collection('transactions')
                .where('date', '>=', todayLocalStart)
                .get();
            
            let totalSales = 0;
            txsSnap.docs.forEach(doc => {
                const tx = doc.data();
                if (tx.status !== 'VOID') {
                    totalSales += tx.totalAmount || 0;
                }
            });

            // 2. Query today's attendance count
            const attendanceSnap = await db.collection('attendance')
                .where('checkInTime', '>=', todayLocalStart)
                .get();
            const attendanceCount = attendanceSnap.size;

            // 3. Query today's closed shifts to calculate total discrepancy
            // We query by date range to read only today's shifts (saves Firestore reads)
            const shiftsSnap = await db.collection('shifts')
                .where('endTime', '>=', todayLocalStart)
                .get();
            
            let totalDiscrepancies = 0;
            shiftsSnap.docs.forEach(doc => {
                const shift = doc.data();
                if (shift.status === 'CLOSED') {
                    totalDiscrepancies += shift.discrepancy || 0;
                }
            });

            // 4. Send report
            const body = `Sales: $${totalSales.toFixed(2)} | Attendance: ${attendanceCount} check-ins | Discrepancies: $${totalDiscrepancies.toFixed(2)}`;
            await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
                title: '📊 Daily Gym Summary',
                body,
                type: 'summary',
                actionUrl: '/reports',
                metadata: {
                    totalSales,
                    attendanceCount,
                    totalDiscrepancies
                }
            });
            console.log('Daily summary successfully dispatched:', body);

            // 5. InBody Scan Compliance Notification (Days 1-10 only, isolated)
            try {
                await runDailyInBodyComplianceNotification(db, dateStr);
            } catch (inbodyErr) {
                console.error('Failed to compile InBody daily compliance notification:', inbodyErr);
            }
        } catch (err) {
            console.error('Failed to compile daily operations summary:', err);
        }
    });


/**
 * Deactivates a member's portal account.
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const deactivateMemberPortalAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check: Must be authenticated and have staff role
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can manage member portal accounts.'
        );
    }

    const { memberId } = data;
    if (!memberId) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: memberId.');
    }

    try {
        const db = admin.firestore();

        // 2. Fetch the member doc
        const memberRef = db.collection('members').doc(memberId);
        const memberSnap = await memberRef.get();
        if (!memberSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'Member not found.');
        }

        const memberData = memberSnap.data() || {};
        const portalUid = memberData.portalUid;
        if (!portalUid) {
            throw new functions.https.HttpsError('failed-precondition', 'Member does not have a portal account.');
        }

        // Update member doc
        await memberRef.update({ portalStatus: 'Inactive' });

        // Update user doc
        await db.collection('users').doc(portalUid).update({ isActive: false });

        return { success: true };
    } catch (error: any) {
        console.error('Error deactivating member portal account:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to deactivate member portal account.', error);
    }
});

/**
 * Reactivates a member's portal account.
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const reactivateMemberPortalAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can manage member portal accounts.'
        );
    }

    const { memberId } = data;
    if (!memberId) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: memberId.');
    }

    try {
        const db = admin.firestore();

        // 2. Fetch the member doc
        const memberRef = db.collection('members').doc(memberId);
        const memberSnap = await memberRef.get();
        if (!memberSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'Member not found.');
        }

        const memberData = memberSnap.data() || {};
        const portalUid = memberData.portalUid;
        if (!portalUid) {
            throw new functions.https.HttpsError('failed-precondition', 'Member does not have a portal account.');
        }

        // Update member doc
        await memberRef.update({ portalStatus: 'Active' });

        // Update user doc
        await db.collection('users').doc(portalUid).update({ isActive: true });

        return { success: true };
    } catch (error: any) {
        console.error('Error reactivating member portal account:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to reactivate member portal account.', error);
    }
});

/**
 * Resets a member's portal account password to their default temporary birthday PIN (MMDDYYYY).
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const resetMemberPortalAccount = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // 1. Security Check
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only gym staff can reset member portal accounts.'
        );
    }

    const { memberId } = data;
    if (!memberId) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required field: memberId.');
    }

    try {
        const db = admin.firestore();

        // 2. Fetch the member doc
        const memberRef = db.collection('members').doc(memberId);
        const memberSnap = await memberRef.get();
        if (!memberSnap.exists) {
            throw new functions.https.HttpsError('not-found', 'Member not found.');
        }

        const memberData = memberSnap.data() || {};
        const portalUid = memberData.portalUid;
        const birthdayVal = memberData.birthday;

        if (!portalUid) {
            throw new functions.https.HttpsError('failed-precondition', 'Member does not have a portal account.');
        }
        if (!birthdayVal) {
            throw new functions.https.HttpsError('failed-precondition', 'Member does not have a birthdate registered.');
        }

        // Format Birthday PIN (from Firestore Date/Timestamp to MMDDYYYY string in GMT+8)
        let birthdayDate: Date;
        if (birthdayVal.toDate && typeof birthdayVal.toDate === 'function') {
            birthdayDate = birthdayVal.toDate();
        } else {
            birthdayDate = new Date(birthdayVal);
        }

        if (isNaN(birthdayDate.getTime())) {
            throw new functions.https.HttpsError('failed-precondition', 'Invalid birthdate format registered.');
        }

        // Adjust to GMT+8 (Philippines timezone) to prevent UTC date shift
        const phOffset = 8 * 60 * 60 * 1000; 
        const localDate = new Date(birthdayDate.getTime() + phOffset);

        const mm = String(localDate.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(localDate.getUTCDate()).padStart(2, '0');
        const yyyy = String(localDate.getUTCFullYear());
        const birthdayPin = `${mm}${dd}${yyyy}`; // MMDDYYYY PIN

        // Update password using Firebase Auth admin SDK
        await admin.auth().updateUser(portalUid, {
            password: birthdayPin
        });

        return { success: true };
    } catch (error: any) {
        console.error('Error resetting member portal account:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to reset member portal account.', error);
    }
});

/**
 * Scheduled monthly function (running on the 1st of the month at 00:05 AM Asia/Manila)
 * to evaluate and update monthly badges and check-in streak/rank down updates for all members.
 */
export const processMonthlyBadgesAndRanks = functions.pubsub.schedule('5 0 1 * *')
    .timeZone('Asia/Manila')
    .onRun(async (context) => {
        const db = admin.firestore();
        const manilaDateStr = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila' });
        const manilaDate = new Date(manilaDateStr);

        try {
            const membersSnap = await db.collection('members').get();
            const batch = db.batch();
            let writeCount = 0;
            const batches: admin.firestore.WriteBatch[] = [batch];

            const ninetyDaysAgo = new Date(manilaDate);
            ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

            // Get previous month string, e.g. "2026-05" if today is June 1st
            const prevMonthDate = new Date(manilaDate.getFullYear(), manilaDate.getMonth() - 1, 1);
            const prevMonthStr = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;

            for (const memberDoc of membersSnap.docs) {
                const memberId = memberDoc.id;
                const memberData = memberDoc.data() || {};
                
                const attendanceSnap = await db.collection('attendance')
                    .where('memberId', '==', memberId)
                    .where('checkInTime', '>=', ninetyDaysAgo)
                    .get();
                
                const dates = attendanceSnap.docs
                    .map(doc => doc.data().date)
                    .filter(Boolean);

                // 1. Calculate tier level
                const countVisitsInWindow = (days: number): number => {
                    const limitDate = new Date(manilaDate);
                    limitDate.setDate(limitDate.getDate() - (days - 1));
                    const limitStr = limitDate.toISOString().split('T')[0];
                    return dates.filter(d => d >= limitStr).length;
                };

                const visits30 = countVisitsInWindow(30);
                const visits60 = countVisitsInWindow(60);
                const visits90 = countVisitsInWindow(90);

                let badgeLevel = 0;
                if (visits30 >= 11) {
                    badgeLevel = 1;
                    if (visits60 >= 22) {
                        badgeLevel = 2;
                        if (visits90 >= 33) {
                            badgeLevel = 3;
                        }
                    }
                }

                // 2. Check if streak is broken
                let currentStreak = memberData.attendanceStreak || 0;
                const lastCheckIn = memberData.lastCheckInDate;
                if (lastCheckIn) {
                    const dLast = new Date(lastCheckIn);
                    const diffTime = Math.abs(manilaDate.getTime() - dLast.getTime());
                    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                    if (diffDays >= 3) {
                        currentStreak = 0; // streak broke due to inactivity
                    }
                } else {
                    currentStreak = 0;
                }

                // 3. Earned monthly badge check for the completed month
                const earnedMonthlyBadges = memberData.earnedMonthlyBadges || [];
                if (!earnedMonthlyBadges.includes(prevMonthStr)) {
                    const prevMonthVisits = dates.filter(d => d.startsWith(prevMonthStr)).length;
                    if (prevMonthVisits >= 4) {
                        earnedMonthlyBadges.push(prevMonthStr);
                    }
                }

                const currentBatch = batches[batches.length - 1];
                currentBatch.update(db.collection('members').doc(memberId), {
                    attendanceBadgeLevel: badgeLevel,
                    attendanceStreak: currentStreak,
                    earnedMonthlyBadges: earnedMonthlyBadges
                });

                writeCount++;
                if (writeCount >= 500) {
                    batches.push(db.batch());
                    writeCount = 0;
                }
            }

            for (const b of batches) {
                await b.commit();
            }
            console.log(`Successfully processed monthly badges and rank updates for ${membersSnap.size} members.`);
        } catch (error) {
            console.error('Error processing monthly badges and ranks:', error);
        }
    });

/**
 * Callable HTTP function to retroactively calculate and update badges/streaks
 * for all members in the database (typically run once).
 * Must be called by an ADMIN.
 */
export const retroactivelyProcessAllBadges = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    // Security Check
    if (!context.auth || !context.auth.token.roles || !context.auth.token.roles.includes('ADMIN')) {
        throw new functions.https.HttpsError(
            'permission-denied',
            'Only admins can trigger retroactive badge processing.'
        );
    }

    const db = admin.firestore();
    const manilaDateStr = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Manila' });
    const manilaDate = new Date(manilaDateStr);

    try {
        const membersSnap = await db.collection('members').get();
        let processedCount = 0;
        let batch = db.batch();
        let writeCount = 0;
        const batches: admin.firestore.WriteBatch[] = [batch];

        for (const memberDoc of membersSnap.docs) {
            const memberId = memberDoc.id;

            const attendanceSnap = await db.collection('attendance')
                .where('memberId', '==', memberId)
                .get();

            const dates = attendanceSnap.docs
                .map(doc => doc.data().date)
                .filter(Boolean);

            const result = evaluateAttendance(dates, manilaDate);

            let lastCheckInDate = '';
            if (dates.length > 0) {
                const sortedDates = [...dates].sort();
                lastCheckInDate = sortedDates[sortedDates.length - 1];
            }

            const currentBatch = batches[batches.length - 1];
            currentBatch.update(db.collection('members').doc(memberId), {
                attendanceBadgeLevel: result.badgeLevel,
                attendanceStreak: result.currentStreak,
                earnedMonthlyBadges: result.earnedMonthlyBadges,
                lastCheckInDate: lastCheckInDate || null
            });

            writeCount++;
            processedCount++;
            if (writeCount >= 500) {
                batches.push(db.batch());
                writeCount = 0;
            }
        }

        for (const b of batches) {
            await b.commit();
        }

        return { success: true, processedMembers: processedCount };
    } catch (error: any) {
        console.error('Error running retroactive badge processing:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unable to process retroactive badges.', error);
    }
});

// Gamification Economy
export * from './gamification';

export * from './gamification-audit';

/**
 * Admin callable function to purge legacy spam notifications and chat messages,
 * and mark remaining notifications as read.
 */
export const purgeLegacyNotificationAndChatSpam = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated.');
    }

    const db = admin.firestore();

    // 1. Purge Chat Bot Spam Messages
    const chatSnap = await db.collection('chats/global/messages').get();
    let deletedChatCount = 0;
    let chatBatch = db.batch();
    let chatOpCount = 0;

    for (const doc of chatSnap.docs) {
        const msg = doc.data();
        const txType = msg.metadata?.transactionType;
        const isBotSpam = msg.senderId === 'system' && (
            txType === 'MEMBER_CHECK_IN' ||
            txType === 'STORE_SALE' ||
            (!txType && (msg.senderName === 'GymBot' || msg.content?.includes('Member Checked In') || msg.content?.includes('New Sale')))
        );

        if (isBotSpam) {
            chatBatch.delete(doc.ref);
            deletedChatCount++;
            chatOpCount++;
            if (chatOpCount >= 400) {
                await chatBatch.commit();
                chatBatch = db.batch();
                chatOpCount = 0;
            }
        }
    }
    if (chatOpCount > 0) {
        await chatBatch.commit();
    }

    // 2. Purge Routine Check-In Notifications for all users and mark remaining as read
    const usersSnap = await db.collection('users').get();
    let deletedNotifsCount = 0;

    for (const userDoc of usersSnap.docs) {
        const notifsSnap = await db.collection(`users/${userDoc.id}/notifications`).get();
        let notifBatch = db.batch();
        let notifOpCount = 0;

        for (const notifDoc of notifsSnap.docs) {
            const notif = notifDoc.data();
            if (notif.title === 'Member Checked In' || notif.title === 'Member Check-In' || notif.type === 'info') {
                notifBatch.delete(notifDoc.ref);
                deletedNotifsCount++;
                notifOpCount++;
            } else if (!notif.read) {
                notifBatch.update(notifDoc.ref, { read: true });
                notifOpCount++;
            }

            if (notifOpCount >= 400) {
                await notifBatch.commit();
                notifBatch = db.batch();
                notifOpCount = 0;
            }
        }

        if (notifOpCount > 0) {
            await notifBatch.commit();
        }
    }

    return {
        success: true,
        deletedChatCount,
        deletedNotifsCount
    };
});

/**
 * Automatically calculates and maintains `hasPendingProgressScan` and `latestScanImageUrl` on the parent member document
 * whenever a measurement record is created, updated, or deleted.
 */
export const onMeasurementWrite = functions.firestore
    .document('/members/{memberId}/measurements/{measurementId}')
    .onWrite(async (change, context) => {
        const memberId = context.params.memberId;
        const db = admin.firestore();

        try {
            // Read all measurements for this member ordered by date descending
            const measurementsSnap = await db
                .collection(`members/${memberId}/measurements`)
                .orderBy('date', 'desc')
                .get();

            let hasPending = false;
            let latestPendingDate: any = null;
            let latestScanImageUrl: string | null = null;
            let pendingProgressScanUrl: string | null = null;

            for (const doc of measurementsSnap.docs) {
                const data = doc.data();
                const isImageUploaded = Boolean(data.reportImageUrl);
                const hasWeight = data.weight !== undefined && data.weight !== null && Number(data.weight) > 0;

                if (isImageUploaded) {
                    if (!latestScanImageUrl) {
                        latestScanImageUrl = data.reportImageUrl;
                    }
                    if (!hasWeight) {
                        hasPending = true;
                        if (!latestPendingDate) {
                            latestPendingDate = data.date;
                            pendingProgressScanUrl = data.reportImageUrl;
                        }
                    }
                }
            }

            const updatePayload: any = {
                hasPendingProgressScan: hasPending
            };
            if (hasPending && latestPendingDate) {
                updatePayload.pendingProgressDate = latestPendingDate;
                if (pendingProgressScanUrl) updatePayload.pendingProgressScanUrl = pendingProgressScanUrl;
            } else if (!hasPending) {
                updatePayload.pendingProgressDate = admin.firestore.FieldValue.delete();
                updatePayload.pendingProgressScanUrl = admin.firestore.FieldValue.delete();
            }

            if (latestScanImageUrl) {
                updatePayload.latestScanImageUrl = latestScanImageUrl;
            } else {
                updatePayload.latestScanImageUrl = admin.firestore.FieldValue.delete();
            }

            await db.collection('members').doc(memberId).set(updatePayload, { merge: true });
            console.log(`[onMeasurementWrite] Updated member ${memberId}: hasPending=${hasPending}, latestScan=${latestScanImageUrl}`);
        } catch (err: any) {
            console.error(`[onMeasurementWrite] Error syncing progress status for member ${memberId}:`, err);
        }
    });

/**
 * Maintenance callable function to scan all members and backfill hasPendingProgressScan and latestScanImageUrl.
 * Only callable by authenticated staff members (ADMIN, MANAGER, STAFF, TRAINER).
 */
export const syncAllMembersProgressScans = functions.https.onCall(async (data: any, context: functions.https.CallableContext) => {
    if (!context.auth || !context.auth.token.roles || 
        !context.auth.token.roles.some((r: string) => ['ADMIN', 'MANAGER', 'STAFF', 'TRAINER'].includes(r))) {
        throw new functions.https.HttpsError('permission-denied', 'Only staff can trigger progress scan sync.');
    }

    const db = admin.firestore();
    const membersSnap = await db.collection('members').get();
    let updatedCount = 0;

    for (const memberDoc of membersSnap.docs) {
        const memberId = memberDoc.id;
        const measurementsSnap = await db
            .collection(`members/${memberId}/measurements`)
            .orderBy('date', 'desc')
            .get();

        let hasPending = false;
        let latestPendingDate: any = null;
        let latestScanImageUrl: string | null = null;
        let pendingProgressScanUrl: string | null = null;

        for (const mDoc of measurementsSnap.docs) {
            const data = mDoc.data();
            const isImage = Boolean(data.reportImageUrl);
            const hasWeight = data.weight !== undefined && data.weight !== null && Number(data.weight) > 0;

            if (isImage) {
                if (!latestScanImageUrl) latestScanImageUrl = data.reportImageUrl;
                if (!hasWeight) {
                    hasPending = true;
                    if (!latestPendingDate) {
                        latestPendingDate = data.date;
                        pendingProgressScanUrl = data.reportImageUrl;
                    }
                }
            }
        }

        const memData = memberDoc.data();
        if (hasPending || memData.hasPendingProgressScan !== hasPending || latestScanImageUrl !== memData.latestScanImageUrl) {
            const payload: any = {
                hasPendingProgressScan: hasPending
            };
            if (hasPending && latestPendingDate) {
                payload.pendingProgressDate = latestPendingDate;
                if (pendingProgressScanUrl) payload.pendingProgressScanUrl = pendingProgressScanUrl;
            } else {
                payload.pendingProgressDate = admin.firestore.FieldValue.delete();
                payload.pendingProgressScanUrl = admin.firestore.FieldValue.delete();
            }

            if (latestScanImageUrl) {
                payload.latestScanImageUrl = latestScanImageUrl;
            } else {
                payload.latestScanImageUrl = admin.firestore.FieldValue.delete();
            }

            await memberDoc.ref.set(payload, { merge: true });
            updatedCount++;
        }
    }

    return { success: true, updatedMembersCount: updatedCount, totalMembers: membersSnap.size };
});

import {
    RotationStaffMember,
    ShiftDefLike,
    determineNextWeekTargets,
    extractPinnedOffDates,
    findSaturdayCloserId,
    generateFairWeeklySchedule
} from './shift-auto-scheduler';

/**
 * Scheduled Cloud Function running every Saturday at 6:00 AM Manila Time.
 * Replaces the legacy verbatim copy with the 3-Week Fair Shift Auto-Scheduler:
 *   1. Inspects actual shifts worked this week & last week (including swaps/edits).
 *   2. Regenerates the next 3 upcoming weeks with fair 5/5/4 rotation (14 shifts / 3 weeks each).
 *   3. Blocks double shifts & clopenings (including Sat Close -> Sun Open) via soft-constraint DP solver.
 *   4. Preserves all non-negotiable Pinned Leave (isPinnedOff) days and non-rotation staff assignments.
 */
export const autoRolloverWeeklyShiftSchedule = functions.pubsub
    .schedule('0 6 * * 6')
    .timeZone('Asia/Manila')
    .onRun(async () => {
        const db = admin.firestore();
        console.log('Running autoRolloverWeeklyShiftSchedule (3-Week Fair Auto-Check, Saturday 6:00 AM PHT)...');

        try {
            // 1. Load Auto-Schedule Config
            const cfgSnap = await db.collection('system').doc('shift_auto_schedule_config').get();
            if (!cfgSnap.exists) {
                console.log('Auto-schedule config (system/shift_auto_schedule_config) not found. Skipping.');
                return null;
            }

            const cfg = cfgSnap.data() || {};
            if (!cfg.enabled) {
                console.log('Auto-scheduler is disabled in system/shift_auto_schedule_config. Skipping.');
                return null;
            }

            const rotationStaffIds: string[] = Array.isArray(cfg.rotationStaffIds) ? cfg.rotationStaffIds : [];
            if (rotationStaffIds.length !== 3) {
                console.log(`Auto-scheduler requires 3 rotation staff; found ${rotationStaffIds.length}. Skipping.`);
                return null;
            }

            // 2. Resolve rotation staff profiles
            const staffMembers: RotationStaffMember[] = [];
            for (const uid of rotationStaffIds) {
                const uSnap = await db.collection('users').doc(uid).get();
                if (!uSnap.exists) continue;
                const uData = uSnap.data() || {};
                if (uData.isActive === false) continue;
                staffMembers.push({
                    staffId: uid,
                    staffName: uData.displayName || uData.email || 'Staff',
                    roles: Array.isArray(uData.roles) ? uData.roles : ['STAFF']
                });
            }

            if (staffMembers.length !== 3) {
                console.log(`Only ${staffMembers.length}/3 active rotation staff found in users collection. Skipping.`);
                return null;
            }

            // 3. Resolve Opening & Closing Shift Definitions (with safe defaults)
            const openingShiftId: string = cfg.openingShiftId || 'opening';
            const closingShiftId: string = cfg.closingShiftId || 'night';
            const lookaheadWeeks: number = Math.min(Math.max(Number(cfg.lookaheadWeeks) || 3, 1), 6);

            const [openSnap, closeSnap] = await Promise.all([
                db.collection('shift_definitions').doc(openingShiftId).get(),
                db.collection('shift_definitions').doc(closingShiftId).get()
            ]);

            const openingShift: ShiftDefLike = openSnap.exists
                ? { id: openSnap.id, ...(openSnap.data() as any) }
                : { id: 'opening', name: 'Opening Shift', startTime: '08:00', endTime: '15:00', requiredHours: 7, isFlexible: false, colorHex: '#f59e0b' };

            const closingShift: ShiftDefLike = closeSnap.exists
                ? { id: closeSnap.id, ...(closeSnap.data() as any) }
                : { id: 'night', name: 'Night / Closing Shift', startTime: '15:00', endTime: '22:00', requiredHours: 7, isFlexible: false, colorHex: '#8b5cf6' };

            // 4. Compute Manila dates (Today is Saturday -> current week = Sun..Sat ending today)
            const now = new Date();
            const manilaStr = now.toLocaleString('en-US', { timeZone: 'Asia/Manila' });
            const manilaNow = new Date(manilaStr);

            const formatYMD = (d: Date) => {
                const y = d.getFullYear();
                const m = String(d.getMonth() + 1).padStart(2, '0');
                const day = String(d.getDate()).padStart(2, '0');
                return `${y}-${m}-${day}`;
            };

            const buildWeekMeta = (sunday: Date) => {
                const days: string[] = [];
                for (let i = 0; i < 7; i++) {
                    const d = new Date(sunday);
                    d.setDate(sunday.getDate() + i);
                    days.push(formatYMD(d));
                }
                const startDate = days[0];
                const endDate = days[6];
                return { weekId: `${startDate}_${endDate}`, startDate, endDate, days };
            };

            // Current week's Sunday (6 days before Saturday; handles any day safely via getDay())
            const currentSunday = new Date(manilaNow);
            currentSunday.setDate(manilaNow.getDate() - manilaNow.getDay());
            currentSunday.setHours(0, 0, 0, 0);

            const prevSunday = new Date(currentSunday);
            prevSunday.setDate(currentSunday.getDate() - 7);

            const currentMeta = buildWeekMeta(currentSunday);
            const prevMeta = buildWeekMeta(prevSunday);

            const [prevWeekSnap, currentWeekSnap] = await Promise.all([
                db.collection('weekly_schedules').doc(prevMeta.weekId).get(),
                db.collection('weekly_schedules').doc(currentMeta.weekId).get()
            ]);

            const prevWeekData = prevWeekSnap.exists ? prevWeekSnap.data() : null;
            const currentWeekData = currentWeekSnap.exists ? currentWeekSnap.data() : null;

            const historyWindow: any[] = [prevWeekData, currentWeekData];
            let prevSatCloserId = findSaturdayCloserId(currentWeekData, closingShift.id);

            const generatedWeekIds: string[] = [];
            const allWarnings: string[] = [];

            // 5. Regenerate next 3 upcoming weeks (+1, +2, +3)
            for (let offset = 1; offset <= lookaheadWeeks; offset++) {
                const targetSunday = new Date(currentSunday);
                targetSunday.setDate(currentSunday.getDate() + offset * 7);
                const meta = buildWeekMeta(targetSunday);

                const existingSnap = await db.collection('weekly_schedules').doc(meta.weekId).get();
                const existingData = existingSnap.exists ? existingSnap.data() : null;

                // Preserve non-negotiable Pinned Leave dates
                const pinnedOffDates = extractPinnedOffDates(existingData, rotationStaffIds);
                const targetCounts = determineNextWeekTargets(rotationStaffIds, historyWindow, pinnedOffDates);

                const solved = generateFairWeeklySchedule({
                    staffMembers,
                    weekDays: meta.days,
                    targetShiftCounts: targetCounts,
                    pinnedOffDates,
                    previousSaturdayCloserId: prevSatCloserId,
                    openingShift,
                    closingShift
                });

                // Preserve non-rotation staff assignments if present
                const mergedAssignments: Record<string, any> = {};
                if (existingData?.assignments) {
                    for (const [sid, sData] of Object.entries<any>(existingData.assignments)) {
                        if (!rotationStaffIds.includes(sid)) {
                            mergedAssignments[sid] = sData;
                        }
                    }
                }
                for (const [sid, sData] of Object.entries<any>(solved.assignments)) {
                    mergedAssignments[sid] = sData;
                }

                const newSchedulePayload = {
                    id: meta.weekId,
                    startDate: meta.startDate,
                    endDate: meta.endDate,
                    status: 'PUBLISHED',
                    assignments: mergedAssignments,
                    autoGenerated: true,
                    autoScheduleWarnings: solved.warnings,
                    createdBy: 'system_auto_scheduler',
                    createdByName: 'Auto Scheduler (Saturday 6AM PHT)',
                    createdAt: existingData?.createdAt || admin.firestore.FieldValue.serverTimestamp(),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                };

                await db.collection('weekly_schedules').doc(meta.weekId).set(newSchedulePayload);

                historyWindow.push(newSchedulePayload);
                prevSatCloserId = solved.saturdayCloserId;
                generatedWeekIds.push(meta.weekId);
                allWarnings.push(...solved.warnings.map(w => `[${meta.startDate}] ${w}`));
            }

            console.log(`3-week fair auto-schedule regenerated cleanly: ${generatedWeekIds.join(', ')}`);

            const warningNote = allWarnings.length > 0
                ? ` (${allWarnings.length} soft-rule notice(s) due to pinned leaves)`
                : '';

            await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
                title: '📅 3-Week Fair Shift Schedule Updated',
                body: `Saturday 6AM auto-check rebalanced the next ${lookaheadWeeks} weeks (${generatedWeekIds[0]?.split('_')[0]} – ${generatedWeekIds[generatedWeekIds.length - 1]?.split('_')[1]})${warningNote}.`,
                type: 'info',
                actionUrl: '/shift-schedules'
            });

            return null;
        } catch (error) {
            console.error('Error in autoRolloverWeeklyShiftSchedule:', error);
            return null;
        }
    });

export {
    autoGenerateWeeklyCustomerCareCampaigns,
    runWeeklyCustomerCareCampaignsNow
} from './customer-care-scheduler';
