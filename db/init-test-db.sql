-- Run once by the local Docker Postgres container: creates a separate
-- database for the automated tests so they never touch your dev data.
CREATE DATABASE listo_test;
