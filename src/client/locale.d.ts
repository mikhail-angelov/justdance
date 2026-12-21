type Messages = typeof import('../messages').messages
declare const UI: { readonly [K in keyof Messages]: Messages[K][number] }
