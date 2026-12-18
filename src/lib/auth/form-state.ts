export type FieldErrors = Partial<Record<"name" | "email" | "password" | "confirmPassword", string>>

export type FormState = {
  status: "idle" | "error" | "success"
  /** Shown above the form; plain sentence. */
  message?: string
  fieldErrors?: FieldErrors
  /** Non-secret values echoed back so the form keeps them after an error. */
  values?: { name?: string; email?: string }
}

export const initialFormState: FormState = { status: "idle" }

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 128
