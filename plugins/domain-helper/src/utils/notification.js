import {randomString} from "@/utils/tool";

const notificationPrefix = "notification"

export function addNotification(title, content) {
    const id = Date.now() + randomString(6);
    const notification = {
        id,
        title,
        content,
        time: new Date().toLocaleString(),
        isRead: false,
        checked: false
    };

    const key = `${notificationPrefix}/${id}`;
    notification._id = key;
    ztools.dbStorage.setItem(key, notification);
    return notification;
}

export function getAllNotification() {
    const allDocs = ztools.db.allDocs(notificationPrefix);
    return allDocs.map(doc => ({
        ...doc.value,
        _id: doc._id
    })).reverse()
}

export function deleteNotification(id) {
    ztools.dbStorage.removeItem(`${notificationPrefix}/${id}`);
}

export function batchDeleteNotifications(ids) {
    const allDocs = ztools.db.allDocs(notificationPrefix);
    ids.forEach(id => {
        const doc = allDocs.find(doc => doc.value.id === id);
        if (doc) {
            ztools.dbStorage.removeItem(doc._id);
        }
    });
}

export function markAsRead(id) {
    const allDocs = ztools.db.allDocs(notificationPrefix);
    const doc = allDocs.find(doc => doc.value.id === id);

    if (doc) {
        const notification = doc.value;
        notification.isRead = true;
        ztools.dbStorage.setItem(doc._id, notification);
    }
}

export function batchMarkAsRead(ids) {
    const allDocs = ztools.db.allDocs(notificationPrefix);
    const docsToUpdate = allDocs.filter(doc => ids.includes(doc.value.id));

    docsToUpdate.forEach(doc => {
        const notification = doc.value;
        notification.isRead = true;
        ztools.dbStorage.setItem(doc._id, notification);
    });
}

export function getUnreadCount() {
    const allDocs = ztools.db.allDocs(notificationPrefix);
    return allDocs.filter(doc => !doc.value.isRead).length;
}