variable "image" {
  description = "Initial container image for the task definition (CI deploys newer tags)"
  type        = string
}

variable "gemini_model" {
  description = "Value of the GEMINI_MODEL environment variable"
  type        = string
}

variable "alert_email" {
  description = "Email address that receives budget alerts"
  type        = string
}