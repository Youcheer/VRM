/* -------------------------------------------------------------------------- */
/* 1. Firebase Initialization & Core Setup                                    */
/* -------------------------------------------------------------------------- */
const firebaseConfig = {
    apiKey: "AIzaSyDPOZeUDp1lZtuxJgaDbLrRmNGbL3E3a4Q",
    authDomain: "vehicale-bcdf7.firebaseapp.com",
    projectId: "vehicale-bcdf7",
    storageBucket: "vehicale-bcdf7.firebasestorage.app",
    messagingSenderId: "60435383241",
    appId: "1:60435383241:web:bbaddebdee13bfa4ca1e18",
    measurementId: "G-1MZD6VW58B"
};
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

let currentUser = null;
let currentView = 'dashboard';
let chartInstance = null; // Holds the dashboard chart
let editingId = null; // For editing records

const formatCurrency = (amount) => 'Rs. ' + new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(amount);
const formatKm = (km) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(km);
const formatDate = (dateStr) => { if (!dateStr) return '-'; const d = new Date(dateStr); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); };
const calcDaysDiff = (targetDate) => { const today = new Date(); today.setHours(0, 0, 0, 0); const target = new Date(targetDate); target.setHours(0, 0, 0, 0); return Math.floor((target - today) / (1000 * 60 * 60 * 24)); };

const closeImageModal = () => document.getElementById('image-modal').classList.add('hidden');
const viewImage = (base64Str) => { document.getElementById('modal-image-view').src = base64Str; document.getElementById('image-modal').classList.remove('hidden'); };

const escapeHtml = (str) => {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

const generateDocId = (prefix = 'rec') => {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    return `${prefix}_${Date.now()}_${rand}`;
};

const fileToBase64 = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (e) => {
        const img = new Image();
        img.src = e.target.result;
        img.onload = () => {
            const canvas = document.createElement('canvas');
            const MAX_WIDTH = 800;
            // Never upscale images smaller than MAX_WIDTH
            const scaleSize = img.width > MAX_WIDTH ? (MAX_WIDTH / img.width) : 1;
            canvas.width = Math.round(img.width * scaleSize);
            canvas.height = Math.round(img.height * scaleSize);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            let dataUrl = canvas.toDataURL('image/jpeg', 0.6);
            // If still close to Firestore's 1 MiB document limit, compress further
            if (dataUrl.length > 700000) {
                dataUrl = canvas.toDataURL('image/jpeg', 0.4);
            }
            if (dataUrl.length > 900000) {
                reject(new Error('Image is too large even after compression (max ~700KB for Firestore). Please choose a smaller image.'));
                return;
            }
            resolve(dataUrl);
        };
        img.onerror = () => reject(new Error('Failed to load selected image.'));
    };
    reader.onerror = error => reject(error);
});

async function fetchCollection(colName) {
    try {
        const snapshot = await db.collection(colName).orderBy('createdAt', 'desc').get();
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } catch (err) {
        // Fallback if any document is missing 'createdAt' (e.g., synced from Android or older backup)
        const snapshot = await db.collection(colName).get();
        return snapshot.docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }
}
