
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';

const app = express();
const PORT = process.env.PORT || 3000;

// === INDEPENDENT CONFIGURATIONS ===
const PAYHERO_CONFIG = {
    authToken: "Basic T2h5cWJBRXZSSkQ1dHhNc1F1bG06R29SRzgwTFFocW00Mm81TDBmMXAzQmU0bTgxVjFyYWRrcTlVUGhJbg==",
    accountId: 5932,
    channelId: 6905,
    apiUrl: "https://backend.payhero.co.ke/api/v2/payments",
    callbackUrl: "https://parero.vercel.app/api/callback",
    timeoutMs: 20000
};

const TALKSASA_CONFIG = {
    apiToken: "4900|vy9YEvxfrbKjZrbclTNI8zELTM5Mrme1wkMMOGsq6f450cb0",
    senderId: "PROCALL",
    notifyPhone: "254710911645", // 0710911645
    channelLabel: "6905 (KCB Account)",
    apiUrl: "https://bulksms.talksasa.com/api/v3/sms/send",
    timeoutMs: 15000
};
// ====================================

// --- Independent Phone & Time Helpers ---
function normalizeKenyanPhone(phone) {
    if (!phone) return '';
    let cleaned = String(phone).replace(/\D/g, '');
    if (cleaned.startsWith('0')) cleaned = `254${cleaned.slice(1)}`;
    else if (cleaned.startsWith('7') || cleaned.startsWith('1')) cleaned = `254${cleaned}`;
    return cleaned;
}

function isValidKenyanPhone(phone) {
    return /^254[17]\d{8}$/.test(phone);
}

function formatKenyaTimestamp(dateObj = new Date()) {
    const date = dateObj.toLocaleDateString('en-KE', {
        timeZone: 'Africa/Nairobi',
        year: 'numeric',
        month: 'short',
        day: '2-digit'
    });
    const time = dateObj.toLocaleTimeString('en-KE', {
        timeZone: 'Africa/Nairobi',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    });
    return { date, time };
}

// --- Independent PayHero Client ---
function createPayHeroClient(config) {
    async function sendStkPush({ amount, phone_number, external_reference }) {
        const numericAmount = Number(amount);
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            throw new Error("A positive amount is required");
        }

        const formattedPhone = normalizeKenyanPhone(phone_number);
        if (!isValidKenyanPhone(formattedPhone)) {
            throw new Error("Enter a valid Kenyan mobile number");
        }

        const reference = external_reference || `INV-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

        const response = await fetch(config.apiUrl, {
            method: 'POST',
            headers: {
                Authorization: config.authToken,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                account_id: config.accountId,
                amount: numericAmount,
                phone_number: formattedPhone,
                channel_id: config.channelId,
                provider: "m-pesa",
                external_reference: reference,
                callback_url: config.callbackUrl
            }),
            signal: AbortSignal.timeout(config.timeoutMs ?? 20000)
        });

        const responseBody = await response.json();
        const paymentData = responseBody?.response && typeof responseBody.response === 'object'
            ? responseBody.response
            : responseBody;

        if (!response.ok || responseBody?.success === false || responseBody?.status === false) {
            throw new Error(responseBody?.message || responseBody?.error || `PayHero HTTP ${response.status}`);
        }

        return {
            external_reference: reference,
            transaction_id: reference,
            CheckoutRequestID: paymentData.CheckoutRequestID || paymentData.checkout_request_id || null,
            MerchantRequestID: paymentData.MerchantRequestID || paymentData.merchant_request_id || null,
            MpesaReceiptNumber: paymentData.MpesaReceiptNumber || paymentData.mpesa_receipt || paymentData.mpesa_token || null
        };
    }

    function parseCallback(payload) {
        const callbackData = payload?.response || payload?.Body?.stkCallback || payload?.stkCallback || payload;
        const rawCode = callbackData?.ResultCode ?? callbackData?.result_code ?? callbackData?.resultCode;
        const resultCode = rawCode !== undefined ? Number(rawCode) : null;
        const metaItems = callbackData?.CallbackMetadata?.Item || [];
        const getMeta = (name) => metaItems.find((item) => item.Name === name)?.Value;

        return {
            raw: callbackData,
            resultCode,
            isSuccess: resultCode === 0,
            resultDesc: callbackData?.ResultDesc || callbackData?.result_desc || '',
            amount: callbackData?.Amount ?? callbackData?.amount ?? getMeta('Amount') ?? null,
            payerPhone: normalizeKenyanPhone(
                callbackData?.Phone ?? callbackData?.phone ?? callbackData?.MSISDN ?? getMeta('PhoneNumber') ?? ''
            ) || null,
            mpesaToken: callbackData?.MpesaReceiptNumber ?? callbackData?.mpesa_receipt ?? callbackData?.mpesa_token ?? getMeta('MpesaReceiptNumber') ?? null
        };
    }

    return { sendStkPush, parseCallback };
}

// --- Independent TalkSasa Client ---
function createTalkSasaClient(config) {
    async function sendSms({ recipient, message, customSenderId }) {
        const formattedRecipient = normalizeKenyanPhone(recipient);
        if (!isValidKenyanPhone(formattedRecipient)) {
            throw new Error("Enter a valid Kenyan mobile number");
        }

        const cleanMessage = String(message || '').trim();
        if (!cleanMessage) {
            throw new Error("Message text is required");
        }

        const response = await fetch(config.apiUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${config.apiToken}`,
                "Content-Type": "application/json",
                Accept: "application/json"
            },
            body: JSON.stringify({
                recipient: formattedRecipient,
                sender_id: customSenderId || config.senderId,
                type: "plain",
                message: cleanMessage
            }),
            signal: AbortSignal.timeout(config.timeoutMs ?? 15000)
        });

        const rawText = await response.text();
        let result;
        try {
            result = JSON.parse(rawText);
        } catch {
            result = { raw: rawText };
        }

        if (!response.ok || result?.status === 'error' || result?.success === false) {
            throw new Error(result?.message || result?.raw || `TalkSasa HTTP ${response.status}`);
        }

        return result;
    }

    async function sendPaymentAlert({ amount, payerPhone, mpesaToken, targetPhone, channel }) {
        const { date, time } = formatKenyaTimestamp();
        const formattedPayer = normalizeKenyanPhone(payerPhone) || payerPhone || 'N/A';

        const message = [
            "PAYMENT RECEIVED",
            `Amount: KES ${amount ?? 'N/A'}`,
            `From: ${formattedPayer}`,
            `M-Pesa Token: ${mpesaToken ?? 'N/A'}`,
            `Channel: ${channel || config.channelLabel}`,
            `Date: ${date}`,
            `Time: ${time}`
        ].join('\n');

        return sendSms({
            recipient: targetPhone || config.notifyPhone,
            message
        });
    }

    return { sendSms, sendPaymentAlert };
}

// --- Instantiate Clients ---
const payhero = createPayHeroClient(PAYHERO_CONFIG);
const sms = createTalkSasaClient(TALKSASA_CONFIG);

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

let latestCallback = null;

app.use((req, res, next) => {
    res.setHeader('ngrok-skip-browser-warning', 'true');
    next();
});

app.get('/api/health', (req, res) => {
    return res.json({
        status: true,
        service: "parero-backend",
        endpoints: {
            sendSms: "https://parero.vercel.app/api/send-sms",
            stkPush: "https://parero.vercel.app/api/stk-push",
            callback: "https://parero.vercel.app/api/callback",
            paymentStatus: "https://parero.vercel.app/api/status"
        }
    });
});

app.post('/api/send-sms', async (req, res) => {
    const { phone_number, message } = req.body || {};
    try {
        const result = await sms.sendSms({ recipient: phone_number, message });
        return res.json({ success: true, message: "SMS sent successfully", data: result });
    } catch (error) {
        console.error("SEND SMS ERROR:", error.message);
        return res.status(400).json({ success: false, error: error.message || "Failed to send SMS" });
    }
});

app.post('/api/stk-push', async (req, res) => {
    const { amount, phone_number } = req.body || {};
    latestCallback = null;

    try {
        const data = await payhero.sendStkPush({ amount, phone_number });
        return res.json({
            success: true,
            message: "STK push sent",
            ...data
        });
    } catch (error) {
        console.error("STK PUSH ERROR:", error.message);
        const isValidation = /amount|mobile number/i.test(error.message);
        return res.status(isValidation ? 400 : 502).json({
            success: false,
            error: isValidation ? error.message : "STK push failed",
            message: error.message
        });
    }
});

app.post('/api/callback', async (req, res) => {
    console.log("PAYMENT CALLBACK RECEIVED");
    console.log(JSON.stringify(req.body, null, 2));

    const parsed = payhero.parseCallback(req.body);
    latestCallback = parsed.raw;

    if (parsed.isSuccess) {
        console.log("PAYMENT SUCCESS");
        try {
            const smsRes = await sms.sendPaymentAlert({
                amount: parsed.amount,
                payerPhone: parsed.payerPhone,
                mpesaToken: parsed.mpesaToken
            });
            console.log("SMS NOTIFICATION SENT:", JSON.stringify(smsRes));
        } catch (smsError) {
            console.error("SMS NOTIFICATION FAILED:", smsError.message);
        }
    } else if (parsed.resultCode !== null) {
        console.log(`Payment status: ${parsed.resultCode} - ${parsed.resultDesc}`);
    }

    return res.json({ received: true });
});

app.get('/api/status', (req, res) => {
    if (!latestCallback) {
        return res.json({ status: false, message: "Waiting for callback..." });
    }
    return res.json({ status: true, response: latestCallback });
});

// Run app.listen() only when executed directly (not when imported by Vercel)
if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
}

export default app;
