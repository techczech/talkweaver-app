/** Format the address beside a QR code without changing its encoded destination. */
export function displayQrAddress(raw: unknown, domainOnOverflow?: boolean): string

/** Format a written address without changing the URL used to open or copy it. */
export function displayWebAddress(raw: unknown, maxLength?: number): string
