variable "db_password" {
  description = "Master password for the database"
  type        = string
  ephemeral   = true
}
variable "restore_from_latest" {
  description = "Restore the database from the newest snapshot of this instance"
  type        = bool
  default     = false
}