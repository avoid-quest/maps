import Constants from 'expo-constants';

/** Set only in QA builds (`extra.qaEndpoint`, from AVOID_MAPS_QA_ENDPOINT in app.config.ts); release builds have none. */
const value: unknown = Constants.expoConfig?.extra?.qaEndpoint;
export const buildQaEndpoint: string | undefined = typeof value === 'string' && value ? value : undefined;
