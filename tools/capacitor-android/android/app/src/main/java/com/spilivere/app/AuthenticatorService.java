package com.spilivere.app;

import android.accounts.AbstractAccountAuthenticator;
import android.accounts.Account;
import android.accounts.AccountManager;
import android.accounts.AccountAuthenticatorResponse;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.IBinder;

public class AuthenticatorService extends Service {
    public static final String ACCOUNT_TYPE = "com.spilivere.app";
    public static final String ACCOUNT_NAME = "SPILOVEURE";
    private Authenticator authenticator;

    @Override
    public void onCreate() {
        super.onCreate();
        authenticator = new Authenticator(this);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return authenticator.getIBinder();
    }

    private static final class Authenticator extends AbstractAccountAuthenticator {
        private final Context context;

        Authenticator(Context context) {
            super(context);
            this.context = context;
        }

        @Override
        public Bundle editProperties(AccountAuthenticatorResponse response, String accountType) {
            return accountIntent(response);
        }

        @Override
        public Bundle addAccount(
            AccountAuthenticatorResponse response,
            String accountType,
            String authTokenType,
            String[] requiredFeatures,
            Bundle options
        ) {
            Account account = new Account(ACCOUNT_NAME, ACCOUNT_TYPE);
            AccountManager accounts = AccountManager.get(context);
            boolean added = accounts.addAccountExplicitly(account, null, null);
            boolean exists = false;
            for (Account existing : accounts.getAccountsByType(ACCOUNT_TYPE)) {
                if (account.equals(existing)) {
                    exists = true;
                    break;
                }
            }
            if (!added && !exists) {
                Bundle error = new Bundle();
                error.putInt(AccountManagerKeys.ERROR_CODE, AccountManagerKeys.ERROR_UNSUPPORTED_OPERATION);
                error.putString(AccountManagerKeys.ERROR_MESSAGE, "Impossible d’ajouter le compte SPILOVEURE.");
                return error;
            }
            Bundle result = new Bundle();
            result.putString(android.accounts.AccountManager.KEY_ACCOUNT_NAME, ACCOUNT_NAME);
            result.putString(android.accounts.AccountManager.KEY_ACCOUNT_TYPE, ACCOUNT_TYPE);
            return result;
        }

        private Bundle accountIntent(AccountAuthenticatorResponse response) {
            Bundle result = new Bundle();
            Intent intent = new Intent(context, MainActivity.class);
            intent.putExtra(AccountManagerKeys.RESPONSE, response);
            result.putParcelable(AccountManagerKeys.INTENT, intent);
            return result;
        }

        @Override
        public Bundle confirmCredentials(AccountAuthenticatorResponse response, Account account, Bundle options) {
            Bundle result = new Bundle();
            result.putBoolean(AccountManagerKeys.BOOLEAN_RESULT, true);
            return result;
        }

        @Override
        public Bundle getAuthToken(
            AccountAuthenticatorResponse response,
            Account account,
            String authTokenType,
            Bundle options
        ) {
            Bundle result = new Bundle();
            result.putString(AccountManagerKeys.ERROR_MESSAGE, "SPILOVEURE Chat utilise la session de l’application.");
            result.putInt(AccountManagerKeys.ERROR_CODE, AccountManagerKeys.ERROR_UNSUPPORTED_OPERATION);
            return result;
        }

        @Override
        public String getAuthTokenLabel(String authTokenType) {
            return "SPILOVEURE Chat";
        }

        @Override
        public Bundle updateCredentials(
            AccountAuthenticatorResponse response,
            Account account,
            String authTokenType,
            Bundle options
        ) {
            return accountIntent(response);
        }

        @Override
        public Bundle hasFeatures(AccountAuthenticatorResponse response, Account account, String[] features) {
            Bundle result = new Bundle();
            result.putBoolean(AccountManagerKeys.BOOLEAN_RESULT, true);
            return result;
        }
    }

    private static final class AccountManagerKeys {
        static final String INTENT = android.accounts.AccountManager.KEY_INTENT;
        static final String RESPONSE = android.accounts.AccountManager.KEY_ACCOUNT_AUTHENTICATOR_RESPONSE;
        static final String BOOLEAN_RESULT = android.accounts.AccountManager.KEY_BOOLEAN_RESULT;
        static final String ERROR_MESSAGE = android.accounts.AccountManager.KEY_ERROR_MESSAGE;
        static final String ERROR_CODE = android.accounts.AccountManager.KEY_ERROR_CODE;
        static final int ERROR_UNSUPPORTED_OPERATION = android.accounts.AccountManager.ERROR_CODE_UNSUPPORTED_OPERATION;
    }
}
