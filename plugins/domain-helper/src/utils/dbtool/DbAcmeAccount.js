export class DbAcmeAccount {
    constructor() {
        this.prefix = 'acme_account';
    }

    getAccount(brand, defaultData = {}) {
        const dataKey = `${this.prefix}/${brand}`;
        return ztools.dbStorage.getItem(dataKey) || defaultData;
    }

    saveAccount(brand, data) {
        const dataKey = `${this.prefix}/${brand}`;
        ztools.dbStorage.setItem(dataKey, data);
    }
}